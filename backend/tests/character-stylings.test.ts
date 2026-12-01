import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { eq } from 'drizzle-orm'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'huobao-char-stylings-'))
process.env.SQLITE_PATH = path.join(root, 'stylings.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.STORAGE_PATH = path.join(root, 'static')
process.env.MYSQL_AUTO_IMPORT = 'false'
process.env.FFMPEG_BIN = '/usr/bin/false'
process.env.FFPROBE_BIN = '/usr/bin/false'

const { initSqliteSchema } = await import('../src/db/sqlite-schema.ts')
const { db, schema } = await import('../src/db/index.ts')
const { buildAnchoredStylingImagePrompt } = await import('../src/services/character-stylings.ts')
const { upsertCharacterStylingCards } = await import('../src/agents/tools/extract-tools.ts')
const { captureStoryboardsSnapshot, restoreEpisodeSnapshot } = await import('../src/services/snapshots.ts')
const { collectActiveMediaReferences } = await import('../src/services/storage-gc.ts')
const charactersRoutes = (await import('../src/routes/characters.ts')).default
const episodesRoutes = (await import('../src/routes/episodes.ts')).default
const storyboardsRoutes = (await import('../src/routes/storyboards.ts')).default

const app = new Hono()
app.route('/characters', charactersRoutes)
app.route('/episodes', episodesRoutes)
app.route('/storyboards', storyboardsRoutes)

// 1x1 PNG
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let lastImageRequestWasMultipart = false
let lastImageRequestPrompt = ''

const server = http.createServer((req, res) => {
  if (req.method === 'POST') {
    const contentType = String(req.headers['content-type'] || '')
    lastImageRequestWasMultipart = contentType.includes('multipart/form-data')
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!lastImageRequestWasMultipart) {
        try { lastImageRequestPrompt = JSON.parse(raw).prompt || '' } catch {}
      } else {
        lastImageRequestPrompt = raw
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ data: [{ url: `${base}/styling-sheet.png` }] }))
    })
    return
  }
  if (req.url?.startsWith('/styling-sheet.png')) {
    res.setHeader('Content-Type', 'image/png')
    res.end(png)
    return
  }
  res.writeHead(404).end()
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${(server.address() as any).port}`

test('initSqliteSchema idempotently upgrades legacy tables with character_stylings and styling_id columns', () => {
  const legacyDb = new Database(':memory:')
  try {
    legacyDb.exec(`
      CREATE TABLE characters (id INTEGER PRIMARY KEY AUTOINCREMENT, drama_id INTEGER NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE storyboard_characters (storyboard_id INTEGER NOT NULL, character_id INTEGER NOT NULL, PRIMARY KEY (storyboard_id, character_id));
      CREATE TABLE sys_task (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, drama_id INTEGER, storyboard_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO storyboard_characters (storyboard_id, character_id) VALUES (10, 20);
    `)
    initSqliteSchema(legacyDb)
    initSqliteSchema(legacyDb) // 重复调用保持幂等

    const sbCharRow = legacyDb.prepare('SELECT storyboard_id, character_id, styling_id FROM storyboard_characters').get() as any
    assert.deepEqual(sbCharRow, { storyboard_id: 10, character_id: 20, styling_id: null })

    const stylingCols = (legacyDb.prepare('PRAGMA table_info(character_stylings)').all() as any[]).map(c => c.name)
    assert.ok(stylingCols.includes('character_id'))
    assert.ok(stylingCols.includes('styling'))
    assert.ok(stylingCols.includes('final_prompt'))
    assert.ok(stylingCols.includes('image_url'))

    const taskCols = (legacyDb.prepare('PRAGMA table_info(sys_task)').all() as any[]).map(c => c.name)
    assert.ok(taskCols.includes('styling_id'))
  } finally {
    legacyDb.close()
  }
})

test('character styling CRUD, storyboard binding, snapshot rollback, GC protection, and base-portrait anchored generation work end-to-end', async () => {
  const ts = new Date().toISOString()
  await fs.mkdir(path.join(root, 'static', 'images'), { recursive: true })
  const baseRelPath = 'static/images/base-hero.png'
  await fs.writeFile(path.join(root, baseRelPath), png)

  const imgCfg = db.insert(schema.aiServiceConfigs).values({
    serviceType: 'image',
    provider: 'openai',
    name: 'OpenAI Image',
    baseUrl: base,
    apiKey: 'sk-test',
    model: '["gpt-image-2"]',
    isActive: true,
    isDefault: true,
    createdAt: ts,
    updatedAt: ts,
  }).returning().get()

  const drama = db.insert(schema.dramas).values({
    title: '多造型测试短剧',
    style: '3d',
    createdAt: ts,
    updatedAt: ts,
  }).returning().get()

  const episode = db.insert(schema.episodes).values({
    dramaId: drama.id,
    episodeNumber: 1,
    title: '第1集',
    imageConfigId: imgCfg.id,
    createdAt: ts,
    updatedAt: ts,
  }).returning().get()

  // 1. 创建角色并赋予默认主形象图
  const createCharResp = await app.request('/characters', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      drama_id: drama.id,
      episode_id: episode.id,
      name: '林小雨',
      role: '主角',
      appearance: '二十出头清秀女性，杏眼，高马尾气质干练',
      styling: '浅灰色通勤西装外套配白衬衫',
    }),
  })
  assert.equal(createCharResp.status, 201)
  const charData = (await createCharResp.json()).data
  assert.deepEqual(charData.stylings, [])

  db.update(schema.characters).set({ imageUrl: baseRelPath, localPath: baseRelPath }).where(eq(schema.characters.id, charData.id)).run()

  // 2. 新增两套造型卡：晚宴礼服 & 战损装
  const st1Resp = await app.request(`/characters/${charData.id}/stylings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '晚宴礼服', styling: '酒红色丝绒露肩长裙，盘发配珍珠耳坠', final_prompt: 'custom gala turnaround prompt' }),
  })
  assert.equal(st1Resp.status, 201)
  const galaCard = (await st1Resp.json()).data

  const st2Resp = await app.request(`/characters/${charData.id}/stylings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '战损装', styling: '撕裂染尘的黑色风衣，脸颊带擦伤' }),
  })
  assert.equal(st2Resp.status, 201)
  const battleCard = (await st2Resp.json()).data

  // 3. 为「晚宴礼服」触发三视图生成：验证自动携带默认主形象图作为垫图（OpenAI edits multipart）且不会覆盖主形象图
  const genResp = await app.request(`/characters/${charData.id}/stylings/${galaCard.id}/generate-image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ episode_id: episode.id }),
  })
  assert.equal(genResp.status, 200)
  const genData = (await genResp.json()).data
  assert.equal(genData.anchored_to_base_portrait, true)

  // 等待异步图片任务落库
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    const t = db.select().from(schema.sysTask).where(eq(schema.sysTask.id, genData.image_generation_id)).get()!
    if (t.status === 'completed') break
    if (t.status === 'failed') assert.fail(`Styling image task failed: ${t.errorMsg}`)
    await new Promise(r => setTimeout(r, 20))
  }

  // OpenAI adapter 有参考图时走 multipart/form-data (/images/edits)，且包含锁脸锚定指令
  assert.equal(lastImageRequestWasMultipart, true)
  assert.match(lastImageRequestPrompt, /Strictly preserve the exact same facial features/)

  const freshChar = db.select().from(schema.characters).where(eq(schema.characters.id, charData.id)).get()!
  const freshGala = db.select().from(schema.characterStylings).where(eq(schema.characterStylings.id, galaCard.id)).get()!
  assert.equal(freshChar.imageUrl, baseRelPath, '主形象图不得被变体造型卡回写覆盖')
  assert.ok(freshGala.imageUrl && freshGala.imageUrl !== baseRelPath, '造型卡应拥有独立生成的三视图路径')

  // 4. 修改造型卡妆造时若未显式传 final_prompt，应自动清空旧 final_prompt
  const updResp = await app.request(`/characters/${charData.id}/stylings/${galaCard.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ styling: '香槟金亮片鱼尾晚礼服，披肩卷发' }),
  })
  assert.equal(updResp.status, 200)
  assert.equal((await updResp.json()).data.final_prompt, null)

  // 5. 分镜绑定特定造型卡 & 读取分镜详情验证有效图片切换
  const sbCreateResp = await app.request('/storyboards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      episode_id: episode.id,
      storyboard_number: 1,
      description: '【镜头1】林小雨身穿晚礼服步入会场',
      character_ids: [charData.id],
      character_stylings: { [charData.id]: galaCard.id },
    }),
  })
  assert.equal(sbCreateResp.status, 201)
  const sbCreated = (await sbCreateResp.json()).data
  assert.deepEqual(sbCreated.character_stylings, { [String(charData.id)]: galaCard.id })

  const sbListResp = await app.request(`/episodes/${episode.id}/storyboards`)
  const sbList = (await sbListResp.json()).data
  assert.equal(sbList.length, 1)
  assert.equal(sbList[0].characters[0].selected_styling_id, galaCard.id)
  assert.equal(sbList[0].characters[0].selected_styling_name, '晚宴礼服')
  assert.equal(sbList[0].characters[0].effective_image_url, freshGala.imageUrl)

  // 6. 快照备份与回滚保留分镜级造型卡选择
  const snapId = await captureStoryboardsSnapshot(episode.id, '造型卡快照测试')
  assert.ok(snapId)
  await app.request(`/storyboards/${sbCreated.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ character_stylings: { [charData.id]: battleCard.id } }),
  })
  await restoreEpisodeSnapshot(episode.id, snapId!)
  const sbAfterRestore = (await (await app.request(`/episodes/${episode.id}/storyboards`)).json()).data
  assert.deepEqual(sbAfterRestore[0].character_stylings, { [String(charData.id)]: galaCard.id })

  // 7. Storage GC 引用采集应保护存活造型卡的三视图与缩略图
  const activeRefs = await collectActiveMediaReferences(0)
  assert.ok(activeRefs.has(freshGala.imageUrl!))

  // 8. 删除造型卡后，已绑定该造型的分镜自动回退为默认主造型（selected_styling_id = null）
  const delResp = await app.request(`/characters/${charData.id}/stylings/${galaCard.id}`, { method: 'DELETE' })
  assert.equal(delResp.status, 200)
  const sbAfterDel = (await (await app.request(`/episodes/${episode.id}/storyboards`)).json()).data
  assert.deepEqual(sbAfterDel[0].character_stylings, {})
  assert.equal(sbAfterDel[0].characters[0].selected_styling_id, null)
  assert.equal(sbAfterDel[0].characters[0].effective_image_url, baseRelPath)

  // 9. AI 提取去重辅助函数 upsertCharacterStylingCards：同名更新未生图造型卡、跳过与默认主妆造重复的项
  const dedupStats = await upsertCharacterStylingCards(drama.id, charData.id, freshChar.styling || '', [
    { name: '默认重复', styling: freshChar.styling || '' },
    { name: '战损装', styling: '破损黑色战术风衣，左肩包扎绷带' },
    { name: '古装前世', styling: '素白广袖汉服，木簪束发' },
  ])
  assert.equal(dedupStats.created, 1)
  assert.equal(dedupStats.updated, 1)

  assert.match(buildAnchoredStylingImagePrompt('turnaround prompt', true), /Strictly preserve/)
  assert.equal(buildAnchoredStylingImagePrompt('turnaround prompt', false), 'turnaround prompt')
})

test.after(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  await fs.rm(root, { recursive: true, force: true })
})

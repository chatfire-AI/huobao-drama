import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import Database from 'better-sqlite3'
import { Hono } from 'hono'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'huobao-opt-'))
process.env.SQLITE_PATH = path.join(root, 'test.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.STORAGE_PATH = path.join(root, 'static')
process.env.MYSQL_AUTO_IMPORT = 'false'

const { db, schema } = await import('../src/db/index.js')
const dramasRoute = (await import('../src/routes/dramas.js')).default
const episodesRoute = (await import('../src/routes/episodes.js')).default
const tasksRoute = (await import('../src/routes/tasks.js')).default
const { storyboardTools } = await import('../src/agents/tools/storyboard-tools.js')
const { buildAgentRequestContext } = await import('../src/agents/context.js')

const app = new Hono()
app.route('/dramas', dramasRoute)
app.route('/episodes', episodesRoute)
app.route('/tasks', tasksRoute)

const ts = '2026-12-14T00:00:00.000Z'

test.after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

test('SQLite schema creates all hot-path lookup indexes', () => {
  const rawDb = new Database(process.env.SQLITE_PATH!, { readonly: true })
  try {
    const rows = rawDb.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]
    const names = new Set(rows.map(r => r.name))
    for (const idx of [
      'idx_episodes_drama_id',
      'idx_characters_drama_id',
      'idx_scenes_drama_id',
      'idx_storyboards_episode_id',
      'idx_props_drama_id',
      'idx_video_merges_episode_id',
      'idx_sys_task_status',
    ]) {
      assert.ok(names.has(idx), `expected SQLite index ${idx} to exist`)
    }
  } finally {
    rawDb.close()
  }
})

test('GET /dramas and /dramas/:id filter soft-deleted scenes/props and omit heavy script blobs on list', async () => {
  const drama = db.insert(schema.dramas).values({ title: 'Opt Drama', createdAt: ts, updatedAt: ts }).returning().get()
  const ep = db.insert(schema.episodes).values({
    dramaId: drama.id,
    episodeNumber: 1,
    title: 'EP1',
    content: 'RAW_BIG_STORY_CONTENT',
    scriptContent: 'FORMATTED_BIG_SCRIPT_CONTENT',
    createdAt: ts,
    updatedAt: ts,
  }).returning().get()

  const liveScene = db.insert(schema.scenes).values({ dramaId: drama.id, location: '客厅', time: '日', prompt: 'p', imageUrl: 'static/images/s1.png', createdAt: ts, updatedAt: ts }).returning().get()
  db.insert(schema.scenes).values({ dramaId: drama.id, location: '已删场景', time: '夜', prompt: 'p', createdAt: ts, updatedAt: ts, deletedAt: ts }).run()

  const liveProp = db.insert(schema.props).values({ dramaId: drama.id, name: '玉佩', createdAt: ts, updatedAt: ts }).returning().get()
  db.insert(schema.props).values({ dramaId: drama.id, name: '已删道具', createdAt: ts, updatedAt: ts, deletedAt: ts }).run()

  const listJson = await (await app.request('/dramas')).json() as any
  const listed = listJson.data.items.find((d: any) => d.id === drama.id)
  assert.ok(listed)
  assert.equal(listed.scenes.length, 1)
  assert.equal(listed.scenes[0].id, liveScene.id)
  assert.equal(listed.episodes.length, 1)
  assert.equal(listed.episodes[0].id, ep.id)
  assert.equal('script_content' in listed.episodes[0], false, 'GET /dramas list should omit heavy script_content')
  assert.equal('content' in listed.episodes[0], false, 'GET /dramas list should omit heavy raw content')

  const detailJson = await (await app.request(`/dramas/${drama.id}`)).json() as any
  assert.equal(detailJson.data.scenes.length, 1)
  assert.equal(detailJson.data.scenes[0].id, liveScene.id)
  assert.equal(detailJson.data.props.length, 1)
  assert.equal(detailJson.data.props[0].id, liveProp.id)
})

test('GET /episodes/:id/storyboards, GET /tasks, and read_storyboard_context support scoped SQL filtering', async () => {
  const drama = db.insert(schema.dramas).values({ title: 'Scoped Drama', createdAt: ts, updatedAt: ts }).returning().get()
  const ep = db.insert(schema.episodes).values({ dramaId: drama.id, episodeNumber: 1, title: 'EP1', scriptContent: 'LONG_SCRIPT_TEXT', createdAt: ts, updatedAt: ts }).returning().get()
  const sb1 = db.insert(schema.storyboards).values({ episodeId: ep.id, storyboardNumber: 1, title: 'S1', description: 'desc1', videoPrompt: 'vp1', duration: 8, createdAt: ts, updatedAt: ts }).returning().get()
  const sb2 = db.insert(schema.storyboards).values({ episodeId: ep.id, storyboardNumber: 2, title: 'S2', description: 'desc2', videoPrompt: 'vp2', duration: 10, createdAt: ts, updatedAt: ts }).returning().get()
  db.insert(schema.storyboards).values({ episodeId: ep.id, storyboardNumber: 3, title: 'Deleted', createdAt: ts, updatedAt: ts, deletedAt: ts }).run()

  const sbRes = await (await app.request(`/episodes/${ep.id}/storyboards`)).json() as any
  assert.deepEqual(sbRes.data.map((s: any) => s.id), [sb1.id, sb2.id])

  const t1 = db.insert(schema.sysTask).values({ type: 'video', dramaId: drama.id, storyboardId: sb1.id, status: 'completed', createdAt: ts, updatedAt: ts }).returning().get()
  const t2 = db.insert(schema.sysTask).values({ type: 'video', dramaId: drama.id, storyboardId: sb1.id, status: 'completed', createdAt: ts, updatedAt: ts }).returning().get()
  db.insert(schema.sysTask).values({ type: 'image', dramaId: drama.id, storyboardId: sb1.id, status: 'completed', createdAt: ts, updatedAt: ts }).run()
  db.insert(schema.sysTask).values({ type: 'video', dramaId: drama.id, storyboardId: sb2.id, status: 'completed', createdAt: ts, updatedAt: ts }).run()

  const taskRes = await (await app.request(`/tasks?type=video&storyboard_id=${sb1.id}`)).json() as any
  assert.deepEqual(taskRes.data.map((t: any) => t.id), [t2.id, t1.id])

  const rc = buildAgentRequestContext({ dramaId: drama.id, episodeId: ep.id })
  const singleCtx: any = await (storyboardTools.readStoryboardContext.execute as any)({ storyboard_id: sb2.id }, { requestContext: rc })
  assert.equal(singleCtx.existing_storyboards.length, 1)
  assert.equal(singleCtx.existing_storyboards[0].id, sb2.id)
  assert.equal('script' in singleCtx, false, 'single-shot context should omit full episode script')

  const summaryCtx: any = await (storyboardTools.readStoryboardContext.execute as any)({ include_existing_details: false }, { requestContext: rc })
  assert.equal(summaryCtx.existing_storyboards.length, 2)
  assert.equal('description' in summaryCtx.existing_storyboards[0], false)
  assert.equal('video_prompt' in summaryCtx.existing_storyboards[0], false)
  assert.equal(summaryCtx.script, 'LONG_SCRIPT_TEXT')
})

test('background agent services disable Mastra p-retry to avoid 3x timeout amplification', async () => {
  const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../src/services')
  for (const file of ['extraction.ts', 'video-prompts.ts', 'final-prompt.ts']) {
    const content = await fs.readFile(path.join(dir, file), 'utf8')
    assert.match(content, /modelSettings:\s*\{\s*maxRetries:\s*0\s*\}/, `${file} should set maxRetries: 0`)
  }
})

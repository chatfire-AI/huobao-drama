import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Hono } from 'hono'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'huobao-skills-route-'))
fs.cpSync(path.resolve(__dirname, '../workspace'), tmpWorkspace, { recursive: true })
process.env.WORKSPACE_PATH = tmpWorkspace

const { default: skillsRoute } = await import('../src/routes/skills.js')
const { loadAgentSkills, refreshSkillWorkspaces } = await import('../src/agents/skills.js')

const app = new Hono()
app.route('/api/v1/skills', skillsRoute)

test.after(() => {
  fs.rmSync(tmpWorkspace, { recursive: true, force: true })
})

test('POST /skills handles empty description, preserves display name, and lists immediately', async () => {
  const res = await app.request('/api/v1/skills', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'script-rewriter/empty-desc-skill', name: '自定义改写规则', description: '' }),
  })
  assert.equal(res.status, 200)
  const created = await res.json() as any
  assert.equal(created.data.id, 'script-rewriter/empty-desc-skill')
  assert.equal(created.data.name, '自定义改写规则')
  assert.ok(created.data.description.length > 0)

  const listRes = await app.request('/api/v1/skills')
  assert.equal(listRes.status, 200)
  const list = (await listRes.json() as any).data as any[]
  const found = list.find(s => s.id === 'script-rewriter/empty-desc-skill')
  assert.ok(found, 'newly created skill with empty description should appear in GET /skills')
  assert.equal(found.name, '自定义改写规则')
})

test('POST /skills safely escapes YAML special characters in description and name', async () => {
  const desc = '规则说明: 支持 #1 "特写" & 镜头节奏'
  const res = await app.request('/api/v1/skills', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'extractor/yaml-special', name: '提取: 高级规则', description: desc }),
  })
  assert.equal(res.status, 200)

  const list = ((await (await app.request('/api/v1/skills')).json()) as any).data as any[]
  const found = list.find(s => s.id === 'extractor/yaml-special')
  assert.ok(found, 'skill with YAML special chars in description should load cleanly')
  assert.equal(found.name, '提取: 高级规则')
  assert.equal(found.description, desc)
})

test('POST /skills handles pure numeric, boolean-like, and date-like directory names', async () => {
  for (const slug of ['121212', 'true', 'null', '2026-12-02']) {
    const id = `script-rewriter/${slug}`
    const res = await app.request('/api/v1/skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name: `技能-${slug}`, description: `描述-${slug}` }),
    })
    assert.equal(res.status, 200, `expected 200 for YAML-typed slug "${slug}"`)
  }
  const list = ((await (await app.request('/api/v1/skills')).json()) as any).data as any[]
  for (const slug of ['121212', 'true', 'null', '2026-12-02']) {
    const found = list.find(s => s.id === `script-rewriter/${slug}`)
    assert.ok(found, `skill ${slug} should be loaded by Mastra`)
    assert.equal(found.name, `技能-${slug}`)
  }
})

test('POST /skills under prompt-generator is loaded by loadAgentSkills("prompt_generator")', async () => {
  const res = await app.request('/api/v1/skills', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'prompt-generator/custom-lighting', name: '布光规范', description: '统一布光关键词' }),
  })
  assert.equal(res.status, 200)

  const loaded = await loadAgentSkills('prompt_generator')
  assert.match(loaded, /prompt-generator\/custom-lighting/)
  assert.match(loaded, /布光规范/)
})

test('POST /skills rejects invalid segment formats aligned with Mastra rules', async () => {
  for (const badId of ['script-rewriter/-bad', 'script-rewriter/bad-', 'script-rewriter/a--b', 'script-rewriter/BadCase', 'script-rewriter/中文']) {
    const res = await app.request('/api/v1/skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: badId, description: 'test' }),
    })
    assert.equal(res.status, 400, `expected 400 for invalid id "${badId}"`)
  }
})

test('POST /skills heals legacy broken ghost SKILL.md while rejecting valid duplicates', async () => {
  // 模拟旧 bug 留下的空 description 隐身坏文件
  const ghostDir = path.join(tmpWorkspace, 'skills', 'storyboard-breaker', 'legacy-ghost')
  fs.mkdirSync(ghostDir, { recursive: true })
  fs.writeFileSync(path.join(ghostDir, 'SKILL.md'), '---\nname: legacy-ghost\ndescription: \n---\n\n# legacy-ghost\n')
  await refreshSkillWorkspaces()

  // 再次创建同名技能应自动覆盖自愈成功
  const healRes = await app.request('/api/v1/skills', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'storyboard-breaker/legacy-ghost', name: '自愈技能', description: '已修复' }),
  })
  assert.equal(healRes.status, 200)

  // 已正常加载的技能再重复创建仍应拒重返回 400
  const dupRes = await app.request('/api/v1/skills', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'storyboard-breaker/legacy-ghost', name: '自愈技能', description: '重复' }),
  })
  assert.equal(dupRes.status, 400)

  // 删除后应从列表消失
  const delRes = await app.request('/api/v1/skills/storyboard-breaker/legacy-ghost', { method: 'DELETE' })
  assert.equal(delRes.status, 200)
  const list = ((await (await app.request('/api/v1/skills')).json()) as any).data as any[]
  assert.equal(list.some(s => s.id === 'storyboard-breaker/legacy-ghost'), false)
})

test('PUT /skills rolls back invalid frontmatter edits instead of hiding the skill', async () => {
  const id = 'script-rewriter/edit-guard'
  const createRes = await app.request('/api/v1/skills', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, name: '编辑保护测试', description: '原始描述' }),
  })
  assert.equal(createRes.status, 200)

  // 把 description 删空提交保存：应拒绝并自动回滚
  const badPut = await app.request(`/api/v1/skills/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '---\nname: edit-guard\ndescription: \n---\n\n# broken\n' }),
  })
  assert.equal(badPut.status, 400)

  // 技能仍留在列表且保留原内容
  const list = ((await (await app.request('/api/v1/skills')).json()) as any).data as any[]
  const found = list.find(s => s.id === id)
  assert.ok(found, 'skill must remain visible after rejected PUT')
  assert.equal(found.description, '原始描述')

  // 合法编辑（含英文变体转义引号）应正常保存与读取
  const enPut = await app.request(`/api/v1/skills/${id}?lang=en`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: '---\nname: edit-guard\ndescription: "Rule: \\"Close-up\\""\nmetadata:\n  title: "Edit Guard EN"\n---\n\n# Edit Guard EN\n' }),
  })
  assert.equal(enPut.status, 200)
  const enList = ((await (await app.request('/api/v1/skills?lang=en')).json()) as any).data as any[]
  const enFound = enList.find(s => s.id === id)
  assert.equal(enFound?.name, 'Edit Guard EN')
  assert.equal(enFound?.description, 'Rule: "Close-up"')
})

test('DELETE /skills on a parent skill preserves nested child custom skills and rejects path traversal', async () => {
  const childId = 'script-rewriter/keep-me'
  const createRes = await app.request('/api/v1/skills', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: childId, name: '保留子技能', description: '不应被父技能删除波及' }),
  })
  assert.equal(createRes.status, 200)

  // 越权路径必须拒绝
  const badDel = await app.request('/api/v1/skills/..%2Fprompts', { method: 'DELETE' })
  assert.equal(badDel.status, 400)

  // 删除父技能 script-rewriter，子技能 script-rewriter/keep-me 必须仍在
  const delParent = await app.request('/api/v1/skills/script-rewriter', { method: 'DELETE' })
  assert.equal(delParent.status, 200)
  const list = ((await (await app.request('/api/v1/skills')).json()) as any).data as any[]
  assert.equal(list.some(s => s.id === 'script-rewriter'), false)
  assert.equal(list.some(s => s.id === childId), true, 'nested child skill must survive parent deletion')
})


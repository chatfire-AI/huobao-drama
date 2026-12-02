/**
 * 技能管理路由 — 全部经 Mastra Workspace API 读写
 * 文件操作 jail 在 backend/workspace/ 目录内
 */
import { Hono } from 'hono'
import { success, badRequest } from '../utils/response.js'
import { refreshSkillWorkspaces, skillsManagerWorkspace } from '../agents/skills.js'

const app = new Hono()
const fsm = () => skillsManagerWorkspace.filesystem!
const LANGS = ['zh', 'en', 'ja', 'ko']
const normalizeLang = (v?: string) => (v && LANGS.includes(v) ? v : 'zh')
/** 技能文件路径；lang 非 zh 时为语言变体 SKILL.<lang>.md */
const skillFile = (id: string, lang?: string) => `skills/${id}/SKILL${lang && lang !== 'zh' ? `.${lang}` : ''}.md`
/** 对齐 Mastra Agent Skills 规范：仅小写字母/数字/连字符，1~64 字符，不能以连字符开头/结尾，不能含连续 -- */
const SKILL_ID_SEGMENT = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

function isValidSkillSegment(seg: string): boolean {
  return SKILL_ID_SEGMENT.test(seg) && !seg.includes('--')
}

function normalizeMetaId(metaPath: string): string {
  return metaPath.replace(/\\/g, '/').replace(/^skills\//, '')
}

function parseSkillId(raw: string): string | null {
  let decoded = raw
  try { decoded = decodeURIComponent(raw) } catch { return null }
  const cleaned = decoded.trim().replace(/^\/+|\/+$/g, '')
  if (!cleaned) return null
  const segments = cleaned.split('/').filter(Boolean)
  if (!segments.length || !segments.every(isValidSkillSegment)) return null
  return segments.join('/')
}

function extractRouteSkillId(reqPath: string): string | null {
  const prefix = '/api/v1/skills/'
  if (!reqPath.startsWith(prefix)) return null
  return parseSkillId(reqPath.slice(prefix.length))
}

function yamlQuote(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/g, ' ').trim())
}

function parseYamlScalar(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s)
      if (typeof parsed === 'string') return parsed
    } catch { /* fallback below */ }
  }
  return s.replace(/^["']|["']$/g, '')
}

// GET /skills?lang= — List all skills (经 workspace.skills 原生发现)
// lang 非 zh 且变体存在时，名称/描述取自语言变体 frontmatter（缺失则回退基础版）
app.get('/', async (c) => {
  const lang = normalizeLang(c.req.query('lang'))
  const metas = await skillsManagerWorkspace.skills?.list() || []
  const out = []
  for (const meta of metas) {
    const id = normalizeMetaId(meta.path)
    const metaTitle = typeof (meta as any)?.metadata?.title === 'string'
      ? String((meta as any).metadata.title).trim()
      : ''
    let name = metaTitle || meta.name
    let description = meta.description || ''
    if (lang !== 'zh' && await fsm().exists(skillFile(id, lang))) {
      const raw = String(await fsm().readFile(skillFile(id, lang), { encoding: 'utf-8' }))
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1] || ''
      const title = /^\s+title:\s*(.+)$/m.exec(fm)?.[1]
      const n = /^name:\s*(.+)$/m.exec(fm)?.[1]
      const d = /^description:\s*(.+)$/m.exec(fm)?.[1]
      const parsedTitle = title ? parseYamlScalar(title) : ''
      const parsedName = n ? parseYamlScalar(n) : ''
      const parsedDesc = d ? parseYamlScalar(d) : ''
      if (parsedTitle) name = parsedTitle
      else if (parsedName && !metaTitle) name = parsedName
      if (parsedDesc) description = parsedDesc
    }
    out.push({ id, name, description })
  }
  return success(c, out)
})

// GET /skills/:id?lang= — Get skill content (raw, 含 frontmatter 供编辑)
// lang 非 zh 时读语言变体；变体缺失回退基础版内容并标记 is_default=true（前端提示「跟随中文」）
app.get('/*', async (c) => {
  const id = extractRouteSkillId(c.req.path)
  if (!id) return badRequest(c, 'Skill 路径无效')
  const lang = normalizeLang(c.req.query('lang'))
  if (!await fsm().exists(skillFile(id))) return badRequest(c, '技能不存在')
  const variantExists = lang !== 'zh' && await fsm().exists(skillFile(id, lang))
  const content = await fsm().readFile(skillFile(id, variantExists ? lang : undefined), { encoding: 'utf-8' })
  return success(c, { id, lang, content, is_default: lang !== 'zh' && !variantExists })
})

// PUT /skills/:id?lang= — Update skill content（lang 非 zh 写语言变体；基础版变更需刷新并校验，防改坏 frontmatter 导致技能隐身）
app.put('/*', async (c) => {
  const id = extractRouteSkillId(c.req.path)
  if (!id) return badRequest(c, 'Skill 路径无效')
  const body = await c.req.json()
  if (typeof body?.content !== 'string') return badRequest(c, 'Skill 内容不能为空')
  const lang = normalizeLang(c.req.query('lang') ?? body.lang)
  if (!await fsm().exists(skillFile(id))) return badRequest(c, '技能不存在')

  const targetFile = skillFile(id, lang)
  const prevContent = lang === 'zh' ? String(await fsm().readFile(targetFile, { encoding: 'utf-8' })) : null

  await fsm().writeFile(targetFile, body.content, { recursive: true })
  // 目录 mtime 不会因文件内容编辑而更新（APFS），显式刷新技能缓存；语言变体直读无需刷新
  if (lang === 'zh') {
    await refreshSkillWorkspaces()
    const metas = await skillsManagerWorkspace.skills?.list() || []
    if (!metas.some(m => normalizeMetaId(m.path) === id)) {
      // 校验失败自动回滚，避免用户改坏 frontmatter 后技能直接从列表消失
      if (prevContent !== null) {
        await fsm().writeFile(targetFile, prevContent, { recursive: true })
        await refreshSkillWorkspaces()
      }
      return badRequest(c, '保存失败：请保留与目录名一致的 name 及非空 description')
    }
  }
  return success(c)
})

// POST /skills — Create new skill directory
app.post('/', async (c) => {
  const body = await c.req.json()
  const rawId = String(body?.id || '').trim().replace(/^\/+|\/+$/g, '')
  const rawDisplayName = String(body?.name || '').trim()
  const rawDescription = String(body?.description || '').trim()

  if (!rawId) return badRequest(c, 'Skill 目录名必填')
  // Mastra 技能规范：frontmatter name 必须与末级目录名一致，且每段只允许小写字母/数字/单连字符（1~64 字符）
  const id = parseSkillId(rawId)
  if (!id) {
    return badRequest(c, 'Skill 目录名仅支持小写字母、数字和连字符（不能以 - 开头/结尾或包含 --）')
  }
  const segments = id.split('/')

  // 若目标文件已存在：已正常加载则拒重；若为历史空 description 造成的失效残留，则允许覆盖自愈
  const targetFile = skillFile(id)
  let overwriteGhost = false
  if (await fsm().exists(targetFile)) {
    const existingMetas = await skillsManagerWorkspace.skills?.list() || []
    const isLoaded = existingMetas.some(m => normalizeMetaId(m.path) === id)
    if (isLoaded) return badRequest(c, '技能已存在')
    overwriteGhost = true
  }

  const slug = segments[segments.length - 1]
  // Mastra 强校验 description 必须为非空字符串（1~1024 字符），且 YAML 值需安全转义
  const safeDescription = (rawDescription || rawDisplayName || slug).replace(/\r?\n/g, ' ').slice(0, 1024)
  const heading = rawDisplayName || slug
  const titleMetaLine = rawDisplayName && rawDisplayName !== slug
    ? `\nmetadata:\n  title: ${yamlQuote(rawDisplayName)}`
    : ''
  const content = `---
name: ${yamlQuote(slug)}
description: ${yamlQuote(safeDescription)}${titleMetaLine}
---

# ${heading}

${rawDescription || '在这里编写 Skill 规范内容。'}
`
  await fsm().writeFile(targetFile, content, { recursive: true, overwrite: overwriteGhost })
  await refreshSkillWorkspaces()

  // 二次核验 Mastra 已成功发现并加载该技能，防止假成功后界面不可见
  const afterMetas = await skillsManagerWorkspace.skills?.list() || []
  if (!afterMetas.some(m => normalizeMetaId(m.path) === id)) {
    try {
      if (overwriteGhost) await fsm().deleteFile(targetFile, { force: true })
      else await fsm().rmdir(`skills/${id}`, { recursive: true })
    } catch { /* ignore */ }
    await refreshSkillWorkspaces()
    return badRequest(c, 'Skill 元数据校验未通过，请检查目录名与描述后重试')
  }

  return success(c, { id, name: heading, description: safeDescription })
})

// DELETE /skills/:id — Delete skill（若目录下含子技能，仅删当前技能的 SKILL*.md，防止误删子技能）
app.delete('/*', async (c) => {
  const id = extractRouteSkillId(c.req.path)
  if (!id) return badRequest(c, 'Skill 路径无效')
  if (!await fsm().exists(`skills/${id}`)) return badRequest(c, '技能不存在')

  const metas = await skillsManagerWorkspace.skills?.list() || []
  const hasChildSkills = metas.some(m => normalizeMetaId(m.path).startsWith(`${id}/`))
  if (hasChildSkills) {
    for (const lang of LANGS) {
      const f = skillFile(id, lang)
      if (await fsm().exists(f)) await fsm().deleteFile(f, { force: true })
    }
  } else {
    await fsm().rmdir(`skills/${id}`, { recursive: true })
  }
  await refreshSkillWorkspaces()
  return success(c)
})

export default app

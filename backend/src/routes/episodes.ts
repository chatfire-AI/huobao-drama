import { Hono } from 'hono'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db, getInsertId, schema } from '../db/index.js'
import { success, notFound, badRequest, now } from '../utils/response.js'
import { toSnakeCaseArray, toSnakeCase } from '../utils/transform.js'
import { getActiveConfigId } from '../services/ai.js'
import { EXTRACT_TARGETS, getExtractionStatus, startExtraction, type ExtractTarget } from '../services/extraction.js'
import { getVideoPromptBatchStatus, startVideoPromptBatch } from '../services/video-prompts.js'
import { captureScriptSnapshot, captureStoryboardsSnapshot, listEpisodeSnapshots, restoreEpisodeSnapshot, type SnapshotType } from '../services/snapshots.js'
import { getStylingsByCharacterIds, serializeCharactersWithStylings } from '../services/character-stylings.js'

const app = new Hono()

// POST /episodes — Create a new episode
app.post('/', async (c) => {
  const body = await c.req.json()
  if (!body.drama_id) return badRequest(c, 'drama_id 必填')

  // 图片/视频配置：显式传入优先，缺省时自动锁定当前启用的最高优先级官方配置
  const imageConfigId = body.image_config_id ?? await getActiveConfigId('image')
  const videoConfigId = body.video_config_id ?? await getActiveConfigId('video')
  if (!imageConfigId) return badRequest(c, '未找到启用的图片生成配置，请先在设置中心添加')
  if (!videoConfigId) return badRequest(c, '未找到启用的视频生成配置，请先在设置中心添加')
  const ts = now()

  // Get next episode number（忽略已软删的集，删除中间集后新集号可复用空位之后的最大值）
  const existing = await db.select().from(schema.episodes)
    .where(and(eq(schema.episodes.dramaId, body.drama_id), isNull(schema.episodes.deletedAt)))
    .orderBy(schema.episodes.episodeNumber)
  const nextNum = existing.length ? Math.max(...existing.map(e => e.episodeNumber)) + 1 : 1

  const res = await db.insert(schema.episodes).values({
    dramaId: body.drama_id,
    episodeNumber: nextNum,
    title: body.title || `第${nextNum}集`,
    imageConfigId,
    videoConfigId,
    // 视频分辨率在创建集时固定（480p/720p/1080p），后续可通过 PUT 修改；各视频适配器再映射为厂商档位
    resolution: ['480p', '720p', '1080p'].includes(body.resolution) ? body.resolution : '720p',
    createdAt: ts,
    updatedAt: ts,
  })

  const [ep] = await db.select().from(schema.episodes)
    .where(eq(schema.episodes.id, getInsertId(res)))
  return success(c, {
    id: ep.id,
    episode_number: ep.episodeNumber,
    title: ep.title,
    image_config_id: ep.imageConfigId,
    video_config_id: ep.videoConfigId,
    resolution: ep.resolution,
  })
})

// PUT /episodes/:id - Update episode fields
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()

  const allowed = ['content', 'script_content', 'title', 'description', 'status', 'resolution']
  const updates: Record<string, any> = {}
  for (const key of allowed) {
    if (key in body) updates[key] = body[key]
  }
  if (Object.keys(updates).length === 0) return badRequest(c, '没有可更新的字段')
  if ('resolution' in updates && !['480p', '720p', '1080p'].includes(updates.resolution)) {
    return badRequest(c, 'resolution 只支持 480p / 720p / 1080p')
  }

  // Map snake_case to camelCase for drizzle
  const drizzleUpdates: Record<string, any> = { updatedAt: now() }
  if ('content' in updates) drizzleUpdates.content = updates.content
  if ('script_content' in updates) drizzleUpdates.scriptContent = updates.script_content
  if ('title' in updates) drizzleUpdates.title = updates.title
  if ('description' in updates) drizzleUpdates.description = updates.description
  if ('status' in updates) drizzleUpdates.status = updates.status
  if ('resolution' in updates) drizzleUpdates.resolution = updates.resolution

  await db.update(schema.episodes).set(drizzleUpdates).where(eq(schema.episodes.id, id))
  return success(c)
})

// DELETE /episodes/:id - Soft delete episode（其分镜/生成记录保留但不可达）
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, id))
  if (!ep) return notFound(c, '剧集不存在')
  await db.update(schema.episodes).set({ deletedAt: now(), updatedAt: now() })
    .where(eq(schema.episodes.id, id))
  return success(c)
})

// GET /episodes/:id/characters — characters linked to this episode (with styling cards)
app.get('/:id/characters', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const links = await db.select().from(schema.episodeCharacters)
    .where(eq(schema.episodeCharacters.episodeId, episodeId))
  const charIds = [...new Set(links.map(l => l.characterId))]
  if (!charIds.length) return success(c, [])
  const result = await db.select().from(schema.characters)
    .where(and(inArray(schema.characters.id, charIds), isNull(schema.characters.deletedAt)))
  return success(c, await serializeCharactersWithStylings(result))
})

// GET /episodes/:id/scenes — scenes linked to this episode
app.get('/:id/scenes', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const links = await db.select().from(schema.episodeScenes)
    .where(eq(schema.episodeScenes.episodeId, episodeId))
  const sceneIds = [...new Set(links.map(l => l.sceneId))]
  if (!sceneIds.length) return success(c, [])
  const result = await db.select().from(schema.scenes)
    .where(and(inArray(schema.scenes.id, sceneIds), isNull(schema.scenes.deletedAt)))
  return success(c, toSnakeCaseArray(result))
})

// GET /episodes/:id/props — props linked to this episode
app.get('/:id/props', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const links = await db.select().from(schema.episodeProps)
    .where(eq(schema.episodeProps.episodeId, episodeId))
  const propIds = [...new Set(links.map(l => l.propId))]
  if (!propIds.length) return success(c, [])
  const result = await db.select().from(schema.props)
    .where(and(inArray(schema.props.id, propIds), isNull(schema.props.deletedAt)))
  return success(c, toSnakeCaseArray(result))
})

// POST /episodes/:id/extract — 异步提取资产（target: characters | scenes | props），立即返回，前端轮询状态
app.post('/:id/extract', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const target = body.target as ExtractTarget
  if (!EXTRACT_TARGETS.includes(target)) return badRequest(c, 'target 必须是 characters / scenes / props')
  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, id))
  if (!ep) return notFound(c, '剧集不存在')
  const started = startExtraction(ep.id, ep.dramaId, target, { model: body.model || undefined, configId: body.config_id ?? undefined })
  return success(c, { target, status: 'running', already_running: !started })
})

// GET /episodes/:id/extract-status — 查询三类资产提取任务状态
app.get('/:id/extract-status', async (c) => {
  const id = Number(c.req.param('id'))
  return success(c, getExtractionStatus(id))
})

// POST /episodes/:id/generate-video-prompts — 异步批量为缺少视频提示词的分镜生成（立即返回，前端轮询状态）
app.post('/:id/generate-video-prompts', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json().catch(() => ({}))
  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, id))
  if (!ep) return notFound(c, '剧集不存在')
  const storyboardIds = Array.isArray(body.storyboard_ids)
    ? body.storyboard_ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0)
    : undefined
  const result = await startVideoPromptBatch(ep.id, ep.dramaId, { model: body.model || undefined, configId: body.config_id ?? undefined }, storyboardIds)
  if (result.total === -1) return success(c, { status: 'running', already_running: true })
  if (!result.started) return success(c, { status: 'idle', total: 0 })
  return success(c, { status: 'running', total: result.total })
})

// GET /episodes/:id/video-prompts-status — 查询批量视频提示词任务状态
app.get('/:id/video-prompts-status', async (c) => {
  const id = Number(c.req.param('id'))
  return success(c, getVideoPromptBatchStatus(id))
})

// GET /episodes/:episode_id/storyboards
app.get('/:episode_id/storyboards', async (c) => {
  const episodeId = Number(c.req.param('episode_id'))
  const rows = await db.select().from(schema.storyboards)
    .where(and(eq(schema.storyboards.episodeId, episodeId), isNull(schema.storyboards.deletedAt)))
    .orderBy(schema.storyboards.storyboardNumber)

  if (!rows.length) return success(c, [])

  const sbIds = rows.map(r => r.id)
  const [links, propLinks, episodeCharLinks, episodePropLinks] = await Promise.all([
    db.select().from(schema.storyboardCharacters)
      .where(inArray(schema.storyboardCharacters.storyboardId, sbIds)),
    db.select().from(schema.storyboardProps)
      .where(inArray(schema.storyboardProps.storyboardId, sbIds)),
    db.select().from(schema.episodeCharacters)
      .where(eq(schema.episodeCharacters.episodeId, episodeId)),
    db.select().from(schema.episodeProps)
      .where(eq(schema.episodeProps.episodeId, episodeId)),
  ])

  const charIdsByStoryboard = new Map<number, number[]>()
  const charStylingsByStoryboard = new Map<number, Record<string, number>>()
  for (const link of links) {
    const arr = charIdsByStoryboard.get(link.storyboardId) || []
    arr.push(link.characterId)
    charIdsByStoryboard.set(link.storyboardId, arr)
    if (link.stylingId != null) {
      const stMap = charStylingsByStoryboard.get(link.storyboardId) || {}
      stMap[String(link.characterId)] = link.stylingId
      charStylingsByStoryboard.set(link.storyboardId, stMap)
    }
  }

  const propIdsByStoryboard = new Map<number, number[]>()
  for (const link of propLinks) {
    const arr = propIdsByStoryboard.get(link.storyboardId) || []
    arr.push(link.propId)
    propIdsByStoryboard.set(link.storyboardId, arr)
  }

  const episodeCharIds = [...new Set(episodeCharLinks.map(link => link.characterId))]
  const allChars = episodeCharIds.length
    ? await db.select().from(schema.characters)
      .where(and(inArray(schema.characters.id, episodeCharIds), isNull(schema.characters.deletedAt)))
    : []
  const stylingsByChar = await getStylingsByCharacterIds(allChars.map(c => c.id))

  const episodePropIds = [...new Set(episodePropLinks.map(link => link.propId))]
  const allProps = episodePropIds.length
    ? await db.select().from(schema.props)
      .where(and(inArray(schema.props.id, episodePropIds), isNull(schema.props.deletedAt)))
    : []

  return success(c, rows.map((row) => {
    const rawStylingMap = charStylingsByStoryboard.get(row.id) || {}
    const validStylingMap: Record<string, number> = {}
    const boundChars = allChars
      .filter(ch => (charIdsByStoryboard.get(row.id) || []).includes(ch.id))
      .map(ch => {
        const charStylings = stylingsByChar.get(ch.id) || []
        const requestedStylingId = rawStylingMap[String(ch.id)]
        const activeStyling = requestedStylingId ? charStylings.find(s => s.id === requestedStylingId) : undefined
        if (activeStyling) validStylingMap[String(ch.id)] = activeStyling.id
        return {
          ...toSnakeCase(ch),
          stylings: charStylings.map(s => toSnakeCase(s)),
          selected_styling_id: activeStyling ? activeStyling.id : null,
          selected_styling_name: activeStyling ? activeStyling.name : null,
          effective_image_url: activeStyling ? (activeStyling.imageUrl || '') : (ch.imageUrl || ''),
        }
      })

    return {
      ...toSnakeCase(row),
      character_ids: charIdsByStoryboard.get(row.id) || [],
      character_stylings: validStylingMap,
      prop_ids: propIdsByStoryboard.get(row.id) || [],
      characters: boundChars,
      props: allProps
        .filter(p => (propIdsByStoryboard.get(row.id) || []).includes(p.id))
        .map(p => toSnakeCase(p)),
    }
  }))
})

// GET /episodes/:id/pipeline-status — 流水线进度
// GET /episodes/:id/generation-tasks — 按集聚合 sys_task + video_merges
// sys_task 无 episode_id,通过 storyboard/scene/character/prop 关联键归属到当前集
app.get('/:id/generation-tasks', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId))
  if (!ep) return notFound(c, '剧集不存在')

  const sbs = await db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId, episodeId))
  const storyboardIds = new Set(sbs.map(s => s.id))

  const epScenes = await db.select().from(schema.episodeScenes).where(eq(schema.episodeScenes.episodeId, episodeId))
  const sceneIds = new Set(epScenes.map(r => r.sceneId))
  // 兼容 scenes.episodeId 直挂的旧数据
  const directScenes = await db.select().from(schema.scenes).where(eq(schema.scenes.episodeId, episodeId))
  directScenes.forEach(s => sceneIds.add(s.id))

  const epChars = await db.select().from(schema.episodeCharacters).where(eq(schema.episodeCharacters.episodeId, episodeId))
  const characterIds = new Set(epChars.map(r => r.characterId))

  const dramaProps = await db.select().from(schema.props).where(eq(schema.props.dramaId, ep.dramaId))
  const propIds = new Set(dramaProps.map(p => p.id))

  const allTasks = await db.select().from(schema.sysTask).where(eq(schema.sysTask.dramaId, ep.dramaId))
  const tasks = allTasks
    .filter(t =>
      (t.storyboardId && storyboardIds.has(t.storyboardId)) ||
      (t.sceneId && sceneIds.has(t.sceneId)) ||
      (t.characterId && characterIds.has(t.characterId)) ||
      (t.propId && propIds.has(t.propId))
    )
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))

  const merges = (await db.select().from(schema.videoMerges)
    .where(and(eq(schema.videoMerges.episodeId, episodeId), isNull(schema.videoMerges.deletedAt))))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
    .slice(0, 20)

  const serializedTasks = toSnakeCaseArray(tasks).map((row: any) => {
    let cost = null
    if (row.cost_info) {
      try { cost = JSON.parse(row.cost_info) } catch {}
    }
    return { ...row, cost }
  })

  let totalUsd = 0
  let totalCny = 0
  let imageUsd = 0
  let videoUsd = 0
  let billedCount = 0
  for (const row of serializedTasks) {
    if (row.status === 'failed' || !row.cost || typeof row.cost.cost_usd !== 'number') continue
    totalUsd += row.cost.cost_usd
    totalCny += row.cost.cost_cny || 0
    if (row.type === 'image') imageUsd += row.cost.cost_usd
    else if (row.type === 'video') videoUsd += row.cost.cost_usd
    billedCount++
  }

  return success(c, {
    tasks: serializedTasks,
    merges: toSnakeCaseArray(merges),
    firemux_cost_summary: billedCount > 0
      ? {
          total_usd: Math.round(totalUsd * 1_000_000) / 1_000_000,
          total_cny: Math.round(totalCny * 10_000) / 10_000,
          image_usd: Math.round(imageUsd * 1_000_000) / 1_000_000,
          video_usd: Math.round(videoUsd * 1_000_000) / 1_000_000,
          task_count: billedCount,
        }
      : null,
  })
})

app.get('/:id/pipeline-status', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId))
  if (!ep) return notFound(c, '剧集不存在')

  const chars = await db.select().from(schema.characters).where(eq(schema.characters.dramaId, ep.dramaId))
  const scenes = await db.select().from(schema.scenes).where(eq(schema.scenes.dramaId, ep.dramaId))
  const sbs = await db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId, episodeId))
  const merges = await db.select().from(schema.videoMerges).where(eq(schema.videoMerges.episodeId, episodeId))

  const sbsWithImage = sbs.filter(s => s.composedImage)
  const sbsWithVideo = sbs.filter(s => s.videoUrl)
  const latestMerge = merges[merges.length - 1]

  function stepStatus(done: boolean, partial?: boolean) {
    if (done) return 'done'
    if (partial) return 'partial'
    return 'pending'
  }

  return success(c, {
    episode_id: episodeId,
    steps: {
      script_rewrite: { status: ep.scriptContent ? 'done' : (ep.content ? 'ready' : 'pending') },
      extract_characters: { status: stepStatus(chars.length > 0), count: chars.length },
      extract_scenes: { status: stepStatus(scenes.length > 0), count: scenes.length },
      extract_storyboards: { status: stepStatus(sbs.length > 0), count: sbs.length },
      generate_images: { status: stepStatus(sbsWithImage.length === sbs.length && sbs.length > 0, sbsWithImage.length > 0), completed: sbsWithImage.length, total: sbs.length },
      generate_videos: { status: stepStatus(sbsWithVideo.length === sbs.length && sbs.length > 0, sbsWithVideo.length > 0), completed: sbsWithVideo.length, total: sbs.length },
      merge_episode: { status: latestMerge?.status === 'completed' ? 'done' : (latestMerge ? latestMerge.status : 'pending'), merged_url: latestMerge?.mergedUrl },
    },
  })
})

// GET /episodes/:id/snapshots?type=script|storyboards — 列出剧本或分镜历史快照
app.get('/:id/snapshots', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const rawType = c.req.query('type')
  const type: SnapshotType | undefined = rawType === 'script' || rawType === 'storyboards' ? rawType : undefined
  return success(c, await listEpisodeSnapshots(episodeId, type))
})

// POST /episodes/:id/snapshots — 手动创建当前状态的快照
app.post('/:id/snapshots', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const body = await c.req.json().catch(() => ({}))
  const type: SnapshotType = body?.type === 'storyboards' ? 'storyboards' : 'script'
  const label = typeof body?.label === 'string' && body.label.trim() ? body.label.trim() : '手动保存快照'
  const id = type === 'storyboards'
    ? await captureStoryboardsSnapshot(episodeId, label)
    : await captureScriptSnapshot(episodeId, label)
  if (!id) return badRequest(c, type === 'storyboards' ? '当前暂无可备份的分镜' : '当前暂无可备份的剧本')
  return success(c, { id, snapshot_type: type })
})

// POST /episodes/:id/snapshots/:snapshotId/restore — 一键回滚至指定历史快照
app.post('/:id/snapshots/:snapshotId/restore', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const snapshotId = Number(c.req.param('snapshotId'))
  try {
    const res = await restoreEpisodeSnapshot(episodeId, snapshotId)
    return success(c, { restored: true, snapshot_type: res.snapshotType })
  } catch (err: any) {
    return badRequest(c, err?.message || '回滚快照失败')
  }
})

export default app

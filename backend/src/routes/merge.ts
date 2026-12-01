import fs from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import { and, eq, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { success, badRequest, notFound } from '../utils/response.js'
import { mergeEpisodeVideos, probeClipStream, resolveTargetCanvas } from '../services/ffmpeg-merge.js'
import { buildEpisodeSubtitleCues, formatAss, formatSrt } from '../services/subtitle.js'
import { exportEpisodeJianyingDraft } from '../services/jianying-export.js'
import { toSnakeCase } from '../utils/transform.js'
import { DATA_ROOT, STORAGE_ROOT } from '../utils/paths.js'
import { logTaskError, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'

const app = new Hono()

function toAbsPath(relativePath: string): string {
  if (path.isAbsolute(relativePath)) return relativePath
  if (relativePath.startsWith('static/')) return path.join(DATA_ROOT, relativePath)
  return path.join(STORAGE_ROOT, relativePath)
}

// POST /episodes/:id/merge — 拼接镜头视频(body.storyboard_ids 可选, body.burn_subtitles 可选)
app.post('/episodes/:id/merge', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId))
  if (!ep) return badRequest(c, '剧集不存在')

  let storyboardIds: number[] | undefined
  let burnSubtitles = false
  try {
    const body = await c.req.json()
    if (Array.isArray(body?.storyboard_ids)) {
      storyboardIds = body.storyboard_ids.map(Number).filter(Boolean)
    }
    if (body?.burn_subtitles === true) {
      burnSubtitles = true
    }
  } catch { /* 无 body 时拼接全部 */ }

  try {
    logTaskStart('MergeAPI', 'episode-merge', { episodeId, dramaId: ep.dramaId, storyboardIds, burnSubtitles })
    const mergeId = await mergeEpisodeVideos(episodeId, ep.dramaId, { storyboardIds, burnSubtitles })
    logTaskSuccess('MergeAPI', 'episode-merge', { episodeId, mergeId })
    return success(c, { merge_id: mergeId, status: 'processing' })
  } catch (err: any) {
    logTaskError('MergeAPI', 'episode-merge', { episodeId, error: err.message })
    return badRequest(c, err.message)
  }
})

// GET /episodes/:id/merge — 查询最新拼接状态
app.get('/episodes/:id/merge', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const merges = await db.select().from(schema.videoMerges)
    .where(eq(schema.videoMerges.episodeId, episodeId))

  const latest = merges[merges.length - 1]
  if (!latest) return success(c, null)

  return success(c, toSnakeCase(latest))
})

// GET /episodes/:id/merges — 成片列表(全部拼接记录,新的在前)
app.get('/episodes/:id/merges', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const merges = await db.select().from(schema.videoMerges)
    .where(and(eq(schema.videoMerges.episodeId, episodeId), isNull(schema.videoMerges.deletedAt)))
  merges.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
  return success(c, merges.slice(0, 30).map(toSnakeCase))
})

// GET /episodes/:id/subtitles?format=srt|ass&storyboard_ids=1,2,3 — 导出整集时间轴对齐字幕
app.get('/episodes/:id/subtitles', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const format = (c.req.query('format') || 'srt').toLowerCase() === 'ass' ? 'ass' : 'srt'
  const rawIds = c.req.query('storyboard_ids')
  const filterIds = rawIds ? new Set(rawIds.split(',').map(Number).filter(Boolean)) : null

  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId))
  if (!ep) return notFound(c, '剧集不存在')
  const [drama] = await db.select().from(schema.dramas).where(eq(schema.dramas.id, ep.dramaId))

  let sbs = (await db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .orderBy(schema.storyboards.storyboardNumber))
    .filter(sb => !sb.deletedAt)

  if (filterIds?.size) {
    sbs = sbs.filter(sb => filterIds.has(sb.id))
  }
  if (!sbs.length) return badRequest(c, '当前剧集暂无分镜数据')

  const shotInputs = await Promise.all(
    sbs.map(async (sb) => {
      const url = sb.videoUrl || sb.composedVideoUrl
      let durationSec = sb.duration || 5
      if (url && fs.existsSync(toAbsPath(url))) {
        const probe = await probeClipStream(toAbsPath(url), durationSec)
        durationSec = probe.durationSec
      }
      return {
        storyboardNumber: sb.storyboardNumber,
        description: sb.description,
        durationSec,
      }
    }),
  )

  const cues = buildEpisodeSubtitleCues(shotInputs)
  if (!cues.length) {
    return badRequest(c, '分镜描述中未检测到角色台词或旁白')
  }

  const canvas = resolveTargetCanvas(drama?.aspectRatio, ep.resolution)
  const content = format === 'ass'
    ? formatAss(cues, { width: canvas.width, height: canvas.height, title: `${drama?.title || 'Drama'} EP${ep.episodeNumber}` })
    : formatSrt(cues)

  const safeTitle = encodeURIComponent(`${drama?.title || 'episode'}_EP${String(ep.episodeNumber).padStart(2, '0')}.${format}`)
  return new Response(content, {
    status: 200,
    headers: {
      'Content-Type': format === 'ass' ? 'text/x-ssa; charset=utf-8' : 'application/x-subrip; charset=utf-8',
      'Content-Disposition': `attachment; filename="subtitles.${format}"; filename*=UTF-8''${safeTitle}`,
    },
  })
})

// GET /episodes/:id/jianying-draft?storyboard_ids=1,2,3 — 一键导出剪映专业版草稿 ZIP
app.get('/episodes/:id/jianying-draft', async (c) => {
  const episodeId = Number(c.req.param('id'))
  const rawIds = c.req.query('storyboard_ids')
  const storyboardIds = rawIds ? rawIds.split(',').map(Number).filter(Boolean) : undefined

  try {
    const { filename, zipBuffer } = await exportEpisodeJianyingDraft(episodeId, storyboardIds)
    const encoded = encodeURIComponent(filename)
    return new Response(new Uint8Array(zipBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Length': String(zipBuffer.length),
        'Content-Disposition': `attachment; filename="jianying_draft.zip"; filename*=UTF-8''${encoded}`,
      },
    })
  } catch (err: any) {
    return badRequest(c, err?.message || '导出剪映草稿失败')
  }
})

export default app

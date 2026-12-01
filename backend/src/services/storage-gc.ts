/**
 * 孤立媒体文件垃圾回收服务（Storage GC）
 *
 * 扫描 static/{images,videos,merged,uploads,temp} 目录，比对数据库活跃实体引用，
 * 在满足安全保护期（默认 24 小时）的前提下识别并回收已软删剧集、覆盖废弃或未被引用的媒体文件。
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { DATA_ROOT } from '../utils/paths.js'
import { thumbPathFor } from '../utils/storage.js'

export interface OrphanScanOptions {
  /** 文件最小存续毫秒数（默认 24 小时，保护正在生成或刚上传的文件） */
  minAgeMs?: number
  /** 是否保留 sys_task 历史抽卡记录中的文件（默认保留最近 7 天内的成功历史记录） */
  keepRecentTaskDays?: number
}

export interface OrphanFileItem {
  relativePath: string
  bucket: 'images' | 'videos' | 'merged' | 'uploads' | 'temp'
  sizeBytes: number
  mtimeMs: number
}

export interface OrphanScanResult {
  totalFiles: number
  totalBytes: number
  byBucket: Record<string, { files: number; bytes: number }>
  items: OrphanFileItem[]
}

function normalizeRelRef(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null
  const trimmed = raw.trim().replace(/^\/+/, '').split('?')[0]
  if (!trimmed.startsWith('static/')) return null
  return trimmed
}

function collectJsonRefs(rawJson: string | null | undefined, target: Set<string>) {
  if (!rawJson) return
  try {
    const parsed = JSON.parse(rawJson)
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (typeof item === 'string') addRefWithCompanions(item, target)
        else if (item && typeof item === 'object' && typeof item.url === 'string') {
          addRefWithCompanions(item.url, target)
        }
      }
    }
  } catch {}
}

function addRefWithCompanions(raw: string | null | undefined, target: Set<string>) {
  const rel = normalizeRelRef(raw)
  if (!rel) return
  target.add(rel)
  // 原图关联缩略图 *_thumb.webp；原视频关联封面帧 *_poster.jpg
  target.add(thumbPathFor(rel))
  target.add(rel.replace(/\.[^./]+$/, '_poster.jpg'))
}

/** 采集数据库所有存活业务实体引用的相对路径集合 */
export async function collectActiveMediaReferences(keepRecentTaskDays = 7): Promise<Set<string>> {
  const refs = new Set<string>()

  const activeDramas = await db.select().from(schema.dramas).where(isNull(schema.dramas.deletedAt))
  const activeDramaIds = new Set(activeDramas.map(d => d.id))
  for (const d of activeDramas) addRefWithCompanions(d.thumbnail, refs)

  const activeEpisodes = (await db.select().from(schema.episodes).where(isNull(schema.episodes.deletedAt)))
    .filter(ep => activeDramaIds.has(ep.dramaId))
  const activeEpisodeIds = new Set(activeEpisodes.map(e => e.id))
  for (const ep of activeEpisodes) {
    addRefWithCompanions(ep.videoUrl, refs)
    addRefWithCompanions(ep.thumbnail, refs)
  }

  const chars = (await db.select().from(schema.characters).where(isNull(schema.characters.deletedAt)))
    .filter(c => activeDramaIds.has(c.dramaId))
  const activeCharacterIds = new Set(chars.map(c => c.id))
  for (const c of chars) {
    addRefWithCompanions(c.imageUrl, refs)
    addRefWithCompanions(c.voiceAudioUrl, refs)
    addRefWithCompanions(c.localPath, refs)
    collectJsonRefs(c.referenceImages, refs)
  }

  const stylings = (await db.select().from(schema.characterStylings).where(isNull(schema.characterStylings.deletedAt)))
    .filter(s => activeDramaIds.has(s.dramaId) && activeCharacterIds.has(s.characterId))
  for (const s of stylings) {
    addRefWithCompanions(s.imageUrl, refs)
    addRefWithCompanions(s.localPath, refs)
  }

  const scenes = (await db.select().from(schema.scenes).where(isNull(schema.scenes.deletedAt)))
    .filter(s => activeDramaIds.has(s.dramaId))
  for (const s of scenes) {
    addRefWithCompanions(s.imageUrl, refs)
    addRefWithCompanions(s.localPath, refs)
  }

  const props = (await db.select().from(schema.props).where(isNull(schema.props.deletedAt)))
    .filter(p => activeDramaIds.has(p.dramaId))
  for (const p of props) {
    addRefWithCompanions(p.imageUrl, refs)
    addRefWithCompanions(p.localPath, refs)
    collectJsonRefs(p.referenceImages, refs)
  }

  const storyboards = (await db.select().from(schema.storyboards).where(isNull(schema.storyboards.deletedAt)))
    .filter(sb => activeEpisodeIds.has(sb.episodeId))
  for (const sb of storyboards) {
    addRefWithCompanions(sb.composedImage, refs)
    addRefWithCompanions(sb.firstFrameImage, refs)
    addRefWithCompanions(sb.lastFrameImage, refs)
    addRefWithCompanions(sb.videoUrl, refs)
    addRefWithCompanions(sb.subtitleUrl, refs)
    addRefWithCompanions(sb.composedVideoUrl, refs)
    collectJsonRefs(sb.referenceImages, refs)
  }

  const merges = (await db.select().from(schema.videoMerges).where(isNull(schema.videoMerges.deletedAt)))
    .filter(m => !m.episodeId || activeEpisodeIds.has(m.episodeId))
  for (const m of merges) {
    addRefWithCompanions(m.mergedUrl, refs)
    collectJsonRefs(m.scenes, refs)
  }

  const assets = (await db.select().from(schema.assets).where(isNull(schema.assets.deletedAt)))
    .filter(a => !a.dramaId || activeDramaIds.has(a.dramaId))
  for (const a of assets) {
    addRefWithCompanions(a.url, refs)
    addRefWithCompanions(a.thumbnailUrl, refs)
    addRefWithCompanions(a.localPath, refs)
  }

  // 保护运行中任务，以及保留期内供分镜历史抽卡切换的任务产物
  const cutoffIso = keepRecentTaskDays > 0
    ? new Date(Date.now() - keepRecentTaskDays * 86_400_000).toISOString()
    : null
  const tasks = await db.select().from(schema.sysTask)
  for (const t of tasks) {
    if (t.status === 'processing') {
      addRefWithCompanions(t.localPath, refs)
      continue
    }
    if (cutoffIso && t.localPath && (!t.dramaId || activeDramaIds.has(t.dramaId)) && t.createdAt >= cutoffIso) {
      addRefWithCompanions(t.localPath, refs)
    }
  }

  return refs
}

const TARGET_BUCKETS = ['images', 'videos', 'merged', 'uploads', 'temp'] as const

export async function scanOrphanedMedia(options: OrphanScanOptions = {}): Promise<OrphanScanResult> {
  const minAgeMs = options.minAgeMs ?? 24 * 3_600_000 // 默认 24 小时宽限期
  const keepRecentTaskDays = options.keepRecentTaskDays ?? 7
  const activeRefs = await collectActiveMediaReferences(keepRecentTaskDays)
  const nowMs = Date.now()

  const items: OrphanFileItem[] = []
  const byBucket: Record<string, { files: number; bytes: number }> = {}

  for (const bucket of TARGET_BUCKETS) {
    const bucketDir = path.join(DATA_ROOT, 'static', bucket)
    let entries
    try {
      entries = await fsp.readdir(bucketDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue
      const fullPath = path.join(bucketDir, entry.name)
      let st
      try {
        st = await fsp.stat(fullPath)
      } catch {
        continue
      }

      if (nowMs - st.mtimeMs < minAgeMs) continue
      const rel = `static/${bucket}/${entry.name}`
      if (bucket !== 'temp' && activeRefs.has(rel)) continue

      items.push({
        relativePath: rel,
        bucket,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
      })
      if (!byBucket[bucket]) byBucket[bucket] = { files: 0, bytes: 0 }
      byBucket[bucket].files += 1
      byBucket[bucket].bytes += st.size
    }
  }

  return {
    totalFiles: items.length,
    totalBytes: items.reduce((sum, i) => sum + i.sizeBytes, 0),
    byBucket,
    items,
  }
}

export async function runStorageGarbageCollection(options: OrphanScanOptions = {}): Promise<{
  deletedFiles: number
  freedBytes: number
  byBucket: Record<string, { files: number; bytes: number }>
}> {
  const scan = await scanOrphanedMedia(options)
  let deletedFiles = 0
  let freedBytes = 0
  const byBucket: Record<string, { files: number; bytes: number }> = {}

  for (const item of scan.items) {
    const abs = path.join(DATA_ROOT, item.relativePath)
    try {
      await fsp.unlink(abs)
      deletedFiles += 1
      freedBytes += item.sizeBytes
      if (!byBucket[item.bucket]) byBucket[item.bucket] = { files: 0, bytes: 0 }
      byBucket[item.bucket].files += 1
      byBucket[item.bucket].bytes += item.sizeBytes
    } catch {
      // 文件已被外部移除，忽略
    }
  }

  return { deletedFiles, freedBytes, byBucket }
}

/**
 * 存储位置信息与孤立缓存垃圾回收路由 — 设置页「存储位置」卡片数据源
 *
 * GET /          → 当前模式(desktop/server)、目录路径、磁盘占用（分桶）与剩余空间。
 * GET /orphans   → 扫描未被引用的孤立历史媒体文件（安全保护期外），预览可释放空间。
 * POST /gc       → 清理孤立媒体文件并立即刷新磁盘占用缓存。
 */
import { Hono } from 'hono'
import { DATA_ROOT, STORAGE_ROOT } from '../utils/paths.js'
import { dbPath } from '../db/index.js'
import { dirUsage, volumeFreeBytes } from '../utils/dirsize.js'
import { runStorageGarbageCollection, scanOrphanedMedia } from '../services/storage-gc.js'
import { getRedactedMediaRelayConfig, probeMediaRelayConnection, saveMediaRelayConfig } from '../services/media-relay.js'
import { badRequest, success } from '../utils/response.js'

const app = new Hono()

const USAGE_TTL_MS = 60_000

interface UsageCache {
  usage: Awaited<ReturnType<typeof dirUsage>> | null
  computedAt: string | null
  computing: boolean
}
const cache: UsageCache = { usage: null, computedAt: null, computing: false }

async function computeUsage() {
  if (cache.computing) return
  cache.computing = true
  try {
    const usage = await dirUsage(DATA_ROOT, dbPath)
    cache.usage = usage
    cache.computedAt = new Date().toISOString()
  } finally {
    cache.computing = false
  }
}

// 启动 10s 后后台预热一次，用户进设置页时大概率已命中缓存
const warmup = setTimeout(() => { void computeUsage() }, 10_000)
warmup.unref?.()

app.get('/', async (c) => {
  const fresh = cache.computedAt && (Date.now() - new Date(cache.computedAt).getTime()) < USAGE_TTL_MS
  let usageStale = false
  if (!fresh) {
    if (cache.usage) {
      // stale-while-revalidate：先回旧值，后台重算
      usageStale = true
      void computeUsage()
    } else {
      // 首次无值，同步等待首算（保证进入页面必有数据）
      await computeUsage()
    }
  }

  const mode = process.env.HUOBAO_DESKTOP === '1' ? 'desktop' : 'server'
  return success(c, {
    mode,
    dataDir: DATA_ROOT,
    storageRoot: STORAGE_ROOT,
    sqlitePath: dbPath,
    usage: cache.usage,
    usageStale: usageStale || cache.computing,
    computedAt: cache.computedAt,
    freeBytes: await volumeFreeBytes(DATA_ROOT),
  })
})

app.get('/orphans', async (c) => {
  const keepDays = Number(c.req.query('keep_days') ?? 7)
  const scan = await scanOrphanedMedia({
    keepRecentTaskDays: Number.isFinite(keepDays) && keepDays >= 0 ? keepDays : 7,
  })
  return success(c, {
    total_files: scan.totalFiles,
    total_bytes: scan.totalBytes,
    by_bucket: scan.byBucket,
  })
})

app.post('/gc', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  const keepDays = Number(body?.keep_days ?? 7)
  const result = await runStorageGarbageCollection({
    keepRecentTaskDays: Number.isFinite(keepDays) && keepDays >= 0 ? keepDays : 7,
  })
  // 清理完成后立即重算占用缓存
  cache.computedAt = null
  await computeUsage()
  return success(c, {
    deleted_files: result.deletedFiles,
    freed_bytes: result.freedBytes,
    by_bucket: result.byBucket,
    usage: cache.usage,
  })
})

app.get('/relay', (c) => {
  return success(c, getRedactedMediaRelayConfig())
})

app.put('/relay', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  return success(c, saveMediaRelayConfig(body))
})

app.post('/relay/test', async (c) => {
  const body = await c.req.json().catch(() => ({}))
  try {
    const res = await probeMediaRelayConnection(body)
    return success(c, res)
  } catch (err: any) {
    return badRequest(c, err?.message || '云存储中转探测失败')
  }
})

export default app

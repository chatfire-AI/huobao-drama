/**
 * 厂商通道级并发调度队列
 *
 * 解决一键批量生图（10~30张）或批量生视频（10~20镜）时瞬时全量并发打满上游 RPM/并发配额，
 * 导致大面积 429 失败的问题。按 serviceType + provider + configId 维度独立控制并发槽位。
 */

export interface QueuedJob {
  taskId: number
  limit: number
  onStart?: () => Promise<void> | void
  job: () => Promise<void>
}

interface ChannelBucket {
  limit: number
  running: Set<number>
  queue: QueuedJob[]
}

const buckets = new Map<string, ChannelBucket>()
const allTrackedTaskIds = new Set<number>()

export function defaultConcurrencyLimit(serviceType: 'image' | 'video'): number {
  if (serviceType === 'image') {
    const envVal = Number(process.env.HUOBAO_IMAGE_CONCURRENCY)
    return Number.isInteger(envVal) && envVal >= 1 && envVal <= 50 ? envVal : 4
  }
  const envVal = Number(process.env.HUOBAO_VIDEO_CONCURRENCY)
  return Number.isInteger(envVal) && envVal >= 1 && envVal <= 20 ? envVal : 2
}

export function buildChannelKey(serviceType: 'image' | 'video', provider: string, configId?: number): string {
  return `${serviceType}:${(provider || 'unknown').toLowerCase()}:${configId ?? 'default'}`
}

function getOrCreateBucket(channelKey: string, limit: number): ChannelBucket {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit) || 1))
  let bucket = buckets.get(channelKey)
  if (!bucket) {
    bucket = { limit: safeLimit, running: new Set(), queue: [] }
    buckets.set(channelKey, bucket)
  } else {
    bucket.limit = safeLimit
  }
  return bucket
}

function pumpBucket(channelKey: string) {
  const bucket = buckets.get(channelKey)
  if (!bucket) return

  while (bucket.running.size < bucket.limit && bucket.queue.length > 0) {
    const next = bucket.queue.shift()!
    bucket.limit = Math.max(1, next.limit)
    bucket.running.add(next.taskId)

    void (async () => {
      try {
        await next.onStart?.()
        await next.job()
      } finally {
        bucket.running.delete(next.taskId)
        allTrackedTaskIds.delete(next.taskId)
        pumpBucket(channelKey)
      }
    })()
  }
}

/**
 * 将生成任务投入对应厂商并发池。
 * @returns `{ queued: boolean }` — `true` 表示当前通道已满进入排队，`false` 表示立即获得执行槽位。
 */
export function scheduleChannelTask(
  channelKey: string,
  limit: number,
  taskId: number,
  job: () => Promise<void>,
  onStart?: () => Promise<void> | void,
): { accepted: boolean; queued: boolean } {
  if (allTrackedTaskIds.has(taskId)) {
    return { accepted: false, queued: false }
  }
  allTrackedTaskIds.add(taskId)
  const bucket = getOrCreateBucket(channelKey, limit)
  const willQueue = bucket.running.size >= bucket.limit
  bucket.queue.push({ taskId, limit: bucket.limit, job, onStart })
  pumpBucket(channelKey)
  return { accepted: true, queued: willQueue }
}

export function isChannelTaskActive(taskId: number): boolean {
  return allTrackedTaskIds.has(taskId)
}

export function getChannelQueueStats(): Record<string, { running: number; queued: number; limit: number }> {
  const out: Record<string, { running: number; queued: number; limit: number }> = {}
  for (const [key, b] of buckets.entries()) {
    if (b.running.size > 0 || b.queue.length > 0) {
      out[key] = { running: b.running.size, queued: b.queue.length, limit: b.limit }
    }
  }
  return out
}

import fs from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { STORAGE_ROOT } from '../utils/paths.js'

export class VideoDownloadError extends Error {
  constructor(public code: string, message: string, public retryable = false) { super(message) }
}

function formatErrorWithCause(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error || 'Unknown failure')
  }
  const base = error.message || error.name || 'Unknown failure'
  const parts: string[] = []
  const visited = new Set<unknown>([error])
  let cur: unknown = (error as { cause?: unknown }).cause
  for (let depth = 0; depth < 2 && cur && typeof cur === 'object' && !visited.has(cur); depth++) {
    visited.add(cur)
    const obj = cur as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown }
    const code = typeof obj.code === 'string' && obj.code.trim() ? obj.code.trim() : ''
    const msg = typeof obj.message === 'string' && obj.message.trim() ? obj.message.trim() : ''
    const detail = code && msg && !msg.includes(code)
      ? `${code}: ${msg}`
      : (code || msg)
    if (detail && detail !== base && !parts.includes(detail)) {
      parts.push(detail)
    }
    cur = obj.cause
  }
  return parts.length > 0 ? `${base} [${parts.join(' -> ')}]` : base
}

/** 不把 API key、签名链接带到诊断文本、日志或剪贴板；同时保留 Node fetch/undici 底层 cause 便于定位建连故障。 */
export function safeTaskError(error: unknown): string {
  return formatErrorWithCause(error)
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL omitted]')
    .replace(/(Bearer\s+)\S+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|signature|token|secret)\s*["']?\s*[:=]\s*["']?)[^\s,"'}&]+/gi, '$1[redacted]')
    .replace(/\bsk-[\w-]+/g, '[redacted]')
    .slice(0, 600)
}

/** 解析 Retry-After 头（支持秒数与 HTTP-date），返回钳制后的毫秒数 */
export function parseRetryAfterMs(headerValue: string | null | undefined, maxMs = 60_000): number | null {
  if (!headerValue) return null
  const trimmed = headerValue.trim()
  if (!trimmed) return null
  const seconds = Number(trimmed)
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(maxMs, Math.max(0, Math.round(seconds * 1000)))
  }
  const timestamp = Date.parse(trimmed)
  if (Number.isFinite(timestamp)) {
    return Math.min(maxMs, Math.max(0, timestamp - Date.now()))
  }
  return null
}

function stripAuthorizationHeader(headers?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'authorization') continue
    out[key] = value
  }
  return out
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** 下载到临时文件，校验容器头后原子改名；同任务重复恢复不会新增媒体文件。 */
export async function downloadVideo(url: string, taskId: number, options: {
  root?: string
  attempts?: number
  timeoutMs?: number
  retryDelayMs?: number
  maxBytes?: number
  headers?: Record<string, string>
  httpsOnly?: boolean
  manualRedirects?: boolean
  maxRedirects?: number
  fetchImpl?: typeof fetch
} = {}): Promise<string> {
  const parsed = new URL(url)
  const allowedProtocols = options.httpsOnly ? ['https:'] : ['http:', 'https:']
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new VideoDownloadError('download_url', options.httpsOnly ? 'Only HTTPS video URLs are allowed' : 'Invalid video URL protocol')
  }
  const root = options.root ?? STORAGE_ROOT
  const dir = path.join(root, 'videos')
  await fs.promises.mkdir(dir, { recursive: true })
  const partial = path.join(dir, `task-${taskId}.part`)
  const attempts = options.attempts ?? 3
  const maxBytes = options.maxBytes ?? 512 * 1024 * 1024
  const maxRedirects = options.maxRedirects ?? 5
  const doFetch = options.fetchImpl ?? fetch

  for (let attempt = 0; attempt < attempts; attempt++) {
    let retryAfterMs: number | null = null
    try {
      const signal = AbortSignal.timeout(options.timeoutMs ?? 120_000)
      let currentUrl = url
      let currentHeaders: Record<string, string> | undefined = options.headers ? { ...options.headers } : undefined
      let resp!: Response

      for (let hop = 0; ; hop++) {
        resp = await doFetch(currentUrl, {
          ...(currentHeaders && Object.keys(currentHeaders).length > 0 ? { headers: currentHeaders } : {}),
          ...(options.manualRedirects ? { redirect: 'manual' as const } : {}),
          signal,
        })
        if (!options.manualRedirects || !REDIRECT_STATUSES.has(resp.status)) break
        await resp.body?.cancel()
        if (hop >= maxRedirects) {
          throw new VideoDownloadError('download_redirect', 'Too many video download redirects')
        }
        const location = resp.headers.get('location')
        if (!location) {
          throw new VideoDownloadError('download_redirect', `Video download redirect ${resp.status} missing Location header`)
        }
        const nextUrl = new URL(location, currentUrl)
        if (!allowedProtocols.includes(nextUrl.protocol)) {
          throw new VideoDownloadError('download_url', options.httpsOnly ? 'Only HTTPS redirect URLs are allowed' : 'Invalid redirect URL protocol')
        }
        currentUrl = nextUrl.toString()
        // 重定向到 CDN 等后续跳时必须剥离 Authorization，防止凭据泄漏
        currentHeaders = stripAuthorizationHeader(currentHeaders)
      }

      if (!resp.ok) {
        retryAfterMs = parseRetryAfterMs(resp.headers.get('retry-after'))
        await resp.body?.cancel()
        throw new VideoDownloadError(
          'download_http',
          `Video download HTTP ${resp.status}`,
          [408, 409, 429].includes(resp.status) || resp.status >= 500,
        )
      }
      if (Number(resp.headers.get('content-length')) > maxBytes) {
        await resp.body?.cancel()
        throw new VideoDownloadError('download_size', 'Video exceeds download size limit')
      }
      if (!resp.body) throw new VideoDownloadError('download_empty', 'Empty video response', true)
      let bytes = 0
      let head = Buffer.alloc(0)
      const validator = new Transform({ transform(chunk, _encoding, callback) {
        bytes += chunk.length
        if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)])
        if (bytes > maxBytes) return callback(new VideoDownloadError('download_size', 'Video exceeds download size limit'))
        callback(null, chunk)
      } })
      await pipeline(Readable.fromWeb(resp.body as any), validator, fs.createWriteStream(partial), { signal })
      const mp4 = head.length >= 12 && head.toString('ascii', 4, 8) === 'ftyp'
      const webm = head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3
      if (!mp4 && !webm) throw new VideoDownloadError('download_format', 'Response is not an MP4 or WebM video')
      const name = `task-${taskId}.${webm ? 'webm' : 'mp4'}`
      await fs.promises.rename(partial, path.join(dir, name))
      return `static/videos/${name}`
    } catch (error) {
      await fs.promises.rm(partial, { force: true })
      const retryable = error instanceof VideoDownloadError ? error.retryable
        : error instanceof TypeError || ['TimeoutError', 'AbortError'].includes((error as Error).name)
      if (!retryable || attempt === attempts - 1) throw error
      const delayMs = retryAfterMs ?? ((options.retryDelayMs ?? 1000) * 2 ** attempt)
      await new Promise(resolve => setTimeout(resolve, delayMs))
    }
  }
  throw new VideoDownloadError('download_failed', 'Video download failed')
}

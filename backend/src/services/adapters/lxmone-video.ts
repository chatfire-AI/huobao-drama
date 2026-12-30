/**
 * lxmone.xyz 视频生成 Adapter（opt-in 第三方统一网关，稳定按秒官转线路）
 *
 * 官方文档: https://lxmone.xyz/docs/
 * 固定默认 Base URL: https://lxmone.xyz/v1
 * 创建任务: POST /v1/videos（单次计费请求，附带 Idempotency-Key 与 redirect: 'error'）
 * 轮询任务: GET  /v1/videos/{id}（支持 429 Retry-After / 409 退避；终态立即停止）
 * 内容回退: GET  /v1/videos/{id}/content（redirect: 'manual'，CDN 跳转剥离 Authorization，仅允许 HTTPS）
 */
import { randomUUID } from 'node:crypto'
import type {
  AIConfig,
  ProviderRequest,
  VideoGenerationRecord,
  VideoGenResponse,
  VideoPollResponse,
  VideoProviderAdapter,
} from './types'
import { joinProviderUrl } from './url'
import { resolveLxmoneBaseUrl } from './lxmone-image'

export const LXMONE_DEFAULT_BASE_URL = 'https://lxmone.xyz/v1'

export const LXMONE_VIDEO_MODELS = [
  'seedance-2.6-flash',
  'seedance-2.6',
  'wan3.0-video',
  'kling-4.5-preview',
  'pixverse-v7',
  'happywan',
] as const

export type LxmoneVideoModel = (typeof LXMONE_VIDEO_MODELS)[number]

const DEFAULT_MODEL: LxmoneVideoModel = 'seedance-2.6-flash'

export const LXMONE_TERMINAL_FAILURE_STATUSES = new Set([
  'failed',
  'unverified',
  'cancelled',
  'canceled',
  'expired',
  'rejected',
])

interface LxmoneVideoModelSpec {
  durationKey: 'duration' | 'seconds'
  minSeconds: number
  maxSeconds: number
  defaultSeconds: number
  resolutions: readonly string[]
  defaultResolution: string
  ratios: readonly string[]
  defaultRatio: string
  maxImages: number
  maxVideos: number
  maxAudios: number
  maxTotal: number
  supportsAudioOutput: boolean
  mutuallyExclusiveFrames: boolean
}

const MODEL_SPECS: Record<LxmoneVideoModel, LxmoneVideoModelSpec> = {
  'seedance-2.6-flash': {
    durationKey: 'duration',
    minSeconds: 4,
    maxSeconds: 30,
    defaultSeconds: 5,
    resolutions: ['480p', '720p', '1080p'],
    defaultResolution: '480p',
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    defaultRatio: '16:9',
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    maxTotal: 20,
    supportsAudioOutput: false,
    mutuallyExclusiveFrames: false,
  },
  'seedance-2.6': {
    durationKey: 'duration',
    minSeconds: 4,
    maxSeconds: 30,
    defaultSeconds: 5,
    resolutions: ['720p', '1080p', '4K'],
    defaultResolution: '720p',
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    defaultRatio: '16:9',
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    maxTotal: 20,
    supportsAudioOutput: true,
    mutuallyExclusiveFrames: false,
  },
  'wan3.0-video': {
    durationKey: 'duration',
    minSeconds: 4,
    maxSeconds: 30,
    defaultSeconds: 5,
    resolutions: ['480p', '720p', '1080p'],
    defaultResolution: '480p',
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', 'auto'],
    defaultRatio: '16:9',
    maxImages: 10,
    maxVideos: 5,
    maxAudios: 5,
    maxTotal: 20,
    supportsAudioOutput: false,
    mutuallyExclusiveFrames: false,
  },
  'kling-4.5-preview': {
    durationKey: 'duration',
    minSeconds: 10,
    maxSeconds: 45,
    defaultSeconds: 10,
    resolutions: ['480p', '1080p'],
    defaultResolution: '480p',
    ratios: ['1:1', '16:9', '9:16', '4:3', '3:4', '21:9'],
    defaultRatio: '16:9',
    maxImages: 2,
    maxVideos: 0,
    maxAudios: 0,
    maxTotal: 2,
    supportsAudioOutput: false,
    mutuallyExclusiveFrames: false,
  },
  'pixverse-v7': {
    durationKey: 'duration',
    minSeconds: 4,
    maxSeconds: 60,
    defaultSeconds: 5,
    resolutions: ['480p', '720p', '1080p', '2K'],
    defaultResolution: '720p',
    ratios: ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9'],
    defaultRatio: '16:9',
    maxImages: 30,
    maxVideos: 5,
    maxAudios: 5,
    maxTotal: 40,
    supportsAudioOutput: true,
    mutuallyExclusiveFrames: true,
  },
  'happywan': {
    durationKey: 'seconds',
    minSeconds: 4,
    maxSeconds: 45,
    defaultSeconds: 5,
    resolutions: ['480p', '720p', '1080p'],
    defaultResolution: '720p',
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    defaultRatio: '16:9',
    maxImages: 50,
    maxVideos: 10,
    maxAudios: 10,
    maxTotal: 70,
    supportsAudioOutput: false,
    mutuallyExclusiveFrames: false,
  },
}

function getModelSpec(model: string): LxmoneVideoModelSpec | null {
  if (Object.prototype.hasOwnProperty.call(MODEL_SPECS, model)) {
    return MODEL_SPECS[model as LxmoneVideoModel]
  }
  return null
}

function parseUrlArray(raw?: string | null): string[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr)
      ? arr.filter((u): u is string => typeof u === 'string').map(u => u.trim()).filter(Boolean)
      : []
  } catch {
    return []
  }
}

function isHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 判断候选 URL 是否指向认证的 /v1/videos/{id}/content 回退路径，
 * 这类地址必须通过 buildContentRequest 走鉴权 + manual redirect 下载。
 */
export function isLxmoneContentFallbackUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (/^\/v1\/videos\/[^/?#]+\/content(?:[?#].*)?$/i.test(trimmed)) return true
  try {
    const parsed = new URL(trimmed)
    return /\/v1\/videos\/[^/]+\/content$/i.test(parsed.pathname)
  } catch {
    return false
  }
}

function extractRawCandidateUrl(result: any): string | null {
  const candidates = [
    result?.metadata?.direct_url,
    result?.video_url,
    result?.url,
    result?.content?.video_url,
    result?.content?.url,
    result?.data?.video_url,
  ]
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) return item.trim()
  }
  return null
}

function extractErrorMessage(result: any, fallback: string): string {
  const err = result?.error
  if (typeof err === 'string' && err.trim()) return err.trim()
  if (err && typeof err === 'object') {
    const code = typeof err.code === 'string' && err.code.trim() ? `[${err.code.trim()}] ` : ''
    const msg = typeof err.message === 'string' && err.message.trim() ? err.message.trim() : ''
    if (msg) return `${code}${msg}`
  }
  if (typeof result?.message === 'string' && result.message.trim()) return result.message.trim()
  return fallback
}

function extractDuration(result: any): number | undefined {
  const raw = result?.duration ?? result?.seconds ?? result?.usage?.output_video_duration ?? result?.content?.duration
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? value : undefined
}

export class LxmoneVideoAdapter implements VideoProviderAdapter {
  provider = 'lxmone'

  buildGenerateRequest(config: AIConfig, record: VideoGenerationRecord): ProviderRequest {
    const baseUrl = resolveLxmoneBaseUrl(config.baseUrl)
    const model = (record.model || config.model || DEFAULT_MODEL).trim()
    const spec = getModelSpec(model)
    if (!spec) {
      throw new Error(`lxmone.xyz 视频适配器仅支持按秒官转模型（${LXMONE_VIDEO_MODELS.join(' / ')}），当前: ${model}`)
    }

    const prompt = (record.prompt || '').trim()
    const firstFrame = (record.firstFrameUrl || record.imageUrl || '').trim()
    const lastFrame = (record.lastFrameUrl || '').trim()
    const refImagesRaw = parseUrlArray(record.referenceImageUrls)
    const refVideos = parseUrlArray(record.referenceVideoUrls)
    const refAudios = parseUrlArray(record.referenceAudioUrls)

    if (lastFrame && !firstFrame) {
      throw new Error(`lxmone.xyz (${model}) 尾帧必须与首帧同时提供`)
    }
    if (spec.mutuallyExclusiveFrames && (firstFrame || lastFrame) && (refImagesRaw.length || refVideos.length || refAudios.length)) {
      throw new Error(`lxmone.xyz (${model}) 首帧模式不能与参考图/参考视频/参考音频混用`)
    }

    const refImages = Array.from(new Set([
      ...(firstFrame ? [firstFrame] : []),
      ...(lastFrame ? [lastFrame] : []),
      ...refImagesRaw,
    ]))

    if (!prompt && refImages.length === 0 && refVideos.length === 0 && refAudios.length === 0) {
      throw new Error(`lxmone.xyz (${model}) 至少需要提供提示词或参考素材`)
    }

    if (refVideos.length > spec.maxVideos) {
      throw new Error(spec.maxVideos === 0
        ? `lxmone.xyz (${model}) 不支持参考视频`
        : `lxmone.xyz (${model}) 参考视频最多 ${spec.maxVideos} 段`)
    }
    if (refAudios.length > spec.maxAudios) {
      throw new Error(spec.maxAudios === 0
        ? `lxmone.xyz (${model}) 不支持参考音频`
        : `lxmone.xyz (${model}) 参考音频最多 ${spec.maxAudios} 段`)
    }
    if (refImages.length > spec.maxImages) {
      throw new Error(`lxmone.xyz (${model}) 参考图片最多 ${spec.maxImages} 张`)
    }
    const totalRefs = refImages.length + refVideos.length + refAudios.length
    if (totalRefs > spec.maxTotal) {
      throw new Error(`lxmone.xyz (${model}) 参考素材总数不能超过 ${spec.maxTotal} 项`)
    }

    for (const url of [...refImages, ...refVideos, ...refAudios]) {
      if (!isHttpsUrl(url)) {
        throw new Error(`lxmone.xyz (${model}) 参考素材仅支持公网 HTTPS URL（不支持 Base64 或非 HTTPS 地址）`)
      }
    }

    const body: Record<string, unknown> = {
      model,
      ...(prompt ? { prompt } : {}),
      [spec.durationKey]: this.normalizeDuration(record.duration, spec),
      resolution: this.normalizeResolution(record.resolution, spec),
      aspect_ratio: this.normalizeRatio(record.aspectRatio, spec),
    }

    if (spec.supportsAudioOutput) {
      body.generate_audio = record.generateAudio !== 0 && record.generateAudio !== false
    }
    if (refImages.length > 0) body.reference_images = refImages
    if (refVideos.length > 0) body.reference_videos = refVideos
    if (refAudios.length > 0) body.reference_audios = refAudios

    const idempotencyKey = `huobao-lxmone-${record.id || 0}-${randomUUID()}`

    return {
      url: joinProviderUrl(baseUrl, '/v1', '/videos'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
        'Idempotency-Key': idempotencyKey,
      },
      body,
      redirect: 'error',
      singleAttempt: true,
    }
  }

  parseGenerateResponse(result: any): VideoGenResponse {
    const status = String(result?.status || '').trim().toLowerCase()
    if (LXMONE_TERMINAL_FAILURE_STATUSES.has(status)) {
      throw new Error(extractErrorMessage(result, `lxmone.xyz video task ${status}`))
    }

    const taskIdRaw = result?.id ?? result?.task_id ?? result?.request_id
    const taskId = taskIdRaw != null && String(taskIdRaw).trim() ? String(taskIdRaw).trim() : undefined
    const candidateUrl = extractRawCandidateUrl(result)

    if ((status === 'completed' || status === 'succeeded') && candidateUrl && !isLxmoneContentFallbackUrl(candidateUrl)) {
      if (!isHttpsUrl(candidateUrl)) {
        throw new Error('lxmone.xyz returned a non-HTTPS video URL')
      }
      return {
        isAsync: false,
        taskId,
        videoUrl: candidateUrl,
        duration: extractDuration(result),
      }
    }

    if (taskId) {
      return { isAsync: true, taskId }
    }

    throw new Error(extractErrorMessage(result, 'lxmone.xyz response missing task id'))
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    const baseUrl = resolveLxmoneBaseUrl(config.baseUrl)
    return {
      url: joinProviderUrl(baseUrl, '/v1', `/videos/${encodeURIComponent(taskId)}`),
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: undefined,
      redirect: 'error',
    }
  }

  buildContentRequest(config: AIConfig, taskId: string): ProviderRequest {
    const baseUrl = resolveLxmoneBaseUrl(config.baseUrl)
    return {
      url: joinProviderUrl(baseUrl, '/v1', `/videos/${encodeURIComponent(taskId)}/content`),
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: undefined,
      redirect: 'manual',
    }
  }

  parsePollResponse(result: any): VideoPollResponse {
    const status = String(result?.status || '').trim().toLowerCase()

    if (status === 'unverified') {
      const detail = extractErrorMessage(result, '')
      return {
        status: 'failed',
        error: detail
          ? `lxmone.xyz task unverified (do not auto-resubmit): ${detail}`
          : 'lxmone.xyz task unverified: preserve task ID and verify manually without resubmitting',
      }
    }

    if (LXMONE_TERMINAL_FAILURE_STATUSES.has(status)) {
      return {
        status: 'failed',
        error: extractErrorMessage(result, `lxmone.xyz video generation ${status}`),
      }
    }

    if (status === 'queued' || status === 'pending') {
      return { status: 'pending' }
    }

    if (status === 'processing' || status === 'in_progress' || status === 'running') {
      return { status: 'processing' }
    }

    if (status === 'completed' || status === 'succeeded') {
      const duration = extractDuration(result)
      const candidateUrl = extractRawCandidateUrl(result)
      if (!candidateUrl || isLxmoneContentFallbackUrl(candidateUrl)) {
        // 无直链或返回 /v1/videos/{id}/content 时交由调用方走鉴权 /content 手动重定向回退下载
        return { status: 'completed', videoUrl: undefined, ...(duration ? { duration } : {}) }
      }
      if (!isHttpsUrl(candidateUrl)) {
        return { status: 'failed', error: 'lxmone.xyz returned a non-HTTPS video URL' }
      }
      return {
        status: 'completed',
        videoUrl: candidateUrl,
        ...(duration ? { duration } : {}),
      }
    }

    return { status: 'processing' }
  }

  extractVideoUrl(result: any): string | null {
    const candidate = extractRawCandidateUrl(result)
    if (!candidate || isLxmoneContentFallbackUrl(candidate)) return null
    return isHttpsUrl(candidate) ? candidate : null
  }

  private normalizeDuration(duration: number | null | undefined, spec: LxmoneVideoModelSpec): number {
    if (duration === null || duration === undefined) return spec.defaultSeconds
    const parsed = Math.round(Number(duration))
    if (!Number.isFinite(parsed) || parsed <= 0) return spec.defaultSeconds
    return Math.min(spec.maxSeconds, Math.max(spec.minSeconds, parsed))
  }

  private normalizeResolution(resolution: string | null | undefined, spec: LxmoneVideoModelSpec): string {
    const raw = String(resolution || '').trim().toLowerCase()
    if (!raw) return spec.defaultResolution
    const matched = spec.resolutions.find(item => item.toLowerCase() === raw)
    return matched || spec.defaultResolution
  }

  private normalizeRatio(ratio: string | null | undefined, spec: LxmoneVideoModelSpec): string {
    const raw = String(ratio || '').trim()
    if (!raw) return spec.defaultRatio
    if (spec.ratios.includes(raw)) return raw
    if (raw === 'adaptive' && spec.ratios.includes('auto')) return 'auto'
    return spec.defaultRatio
  }
}

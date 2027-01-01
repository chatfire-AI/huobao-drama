/**
 * BeatAPI 视频生成 Adapter
 * 端点: POST /v1/videos/tasks -> 异步轮询 GET /v1/tasks/{task_id}
 * 支持 Seedance 2.6 / 2.6 Flash、Muse Video 2、HappyWan、Kling 4.5 Preview 等旗舰视频模型
 *
 * 严格遵循 BeatAPI 公开模型合同 (`GET /v1/media/models`):
 * - `muse-video-2`: 720p, 4-30s, 不接受 `images` (首尾帧), 仅使用 `reference_images` (≤20) / `reference_videos` (≤5) / `reference_audios` (≤5)
 * - `seedance-2.6` / `seedance-2.6-flash`: 720p/1080p, 4-30s, 支持首尾帧 (`images`) 或多模态参考 (`reference_*`)，两者不可混传
 * - `happywan`: 480p/720p/1080p, 4-45s, 支持首尾帧 (`images`) 或多模态参考
 * - `kling-v4.5-preview`: 480p/1080p, 4-45s, 支持文本与首尾帧 (`images` ≤2)
 */
import type {
  VideoProviderAdapter,
  ProviderRequest,
  AIConfig,
  VideoGenerationRecord,
  VideoGenResponse,
  VideoPollResponse,
} from './types'
import { joinProviderUrl } from './url'

const DEFAULT_VIDEO_MODEL = 'muse-video-2'

interface VideoModelContract {
  minDuration: number
  maxDuration: number
  defaultDuration: number
  resolutions: readonly string[]
  defaultResolution: string
  aspectRatios: readonly string[]
  defaultAspectRatio: string
  supportsFrames: boolean
  supportsReferences: boolean
  maxRefImages: number
  maxRefVideos: number
  maxRefAudios: number
  supportsSeed: boolean
}

const MODEL_CONTRACTS: Record<string, VideoModelContract> = {
  'muse-video-2': {
    minDuration: 4,
    maxDuration: 30,
    defaultDuration: 8,
    resolutions: ['720p'],
    defaultResolution: '720p',
    aspectRatios: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    defaultAspectRatio: '16:9',
    supportsFrames: false,
    supportsReferences: true,
    maxRefImages: 20,
    maxRefVideos: 5,
    maxRefAudios: 5,
    supportsSeed: false,
  },
  'seedance-2.6': {
    minDuration: 4,
    maxDuration: 30,
    defaultDuration: 5,
    resolutions: ['720p', '1080p'],
    defaultResolution: '720p',
    aspectRatios: ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    defaultAspectRatio: 'adaptive',
    supportsFrames: true,
    supportsReferences: true,
    maxRefImages: 30,
    maxRefVideos: 10,
    maxRefAudios: 10,
    supportsSeed: true,
  },
  'seedance-2.6-flash': {
    minDuration: 4,
    maxDuration: 30,
    defaultDuration: 5,
    resolutions: ['720p', '1080p'],
    defaultResolution: '720p',
    aspectRatios: ['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'],
    defaultAspectRatio: 'adaptive',
    supportsFrames: true,
    supportsReferences: true,
    maxRefImages: 10,
    maxRefVideos: 5,
    maxRefAudios: 5,
    supportsSeed: true,
  },
  happywan: {
    minDuration: 4,
    maxDuration: 45,
    defaultDuration: 5,
    resolutions: ['480p', '720p', '1080p'],
    defaultResolution: '720p',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'],
    defaultAspectRatio: '16:9',
    supportsFrames: true,
    supportsReferences: true,
    maxRefImages: 50,
    maxRefVideos: 10,
    maxRefAudios: 10,
    supportsSeed: true,
  },
  'kling-v4.5-preview': {
    minDuration: 4,
    maxDuration: 45,
    defaultDuration: 5,
    resolutions: ['480p', '1080p'],
    defaultResolution: '1080p',
    aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'],
    defaultAspectRatio: '16:9',
    supportsFrames: true,
    supportsReferences: false,
    maxRefImages: 0,
    maxRefVideos: 0,
    maxRefAudios: 0,
    supportsSeed: false,
  },
}

function resolveContract(model: string): VideoModelContract {
  if (MODEL_CONTRACTS[model]) return MODEL_CONTRACTS[model]
  if (model.startsWith('seedance-2.6-flash')) return MODEL_CONTRACTS['seedance-2.6-flash']
  if (model.startsWith('seedance-2.6')) return MODEL_CONTRACTS['seedance-2.6']
  if (model.startsWith('happywan')) return MODEL_CONTRACTS.happywan
  if (model.startsWith('kling-v4.5')) return MODEL_CONTRACTS['kling-v4.5-preview']
  return MODEL_CONTRACTS['muse-video-2']
}

function sanitizeMessage(raw: unknown): string {
  const text = typeof raw === 'string'
    ? raw
    : (raw && typeof raw === 'object' ? JSON.stringify(raw) : String(raw || ''))
  return text
    .replace(/data:[^;\s]+;base64,[A-Za-z0-9+/=]+/gi, '[redacted-data-url]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted-key]')
    .slice(0, 500)
}

function assertHttpsUrl(raw: string, label: string): string {
  const trimmed = raw.trim()
  if (/^data:/i.test(trimmed)) {
    throw new Error(`BeatAPI ${label}仅支持公网 HTTPS URL，请先在设置中配置媒体中转或公网地址`)
  }
  if (!/^https:\/\//i.test(trimmed)) {
    throw new Error(`BeatAPI ${label}必须为有效的 https:// URL`)
  }
  return trimmed
}

function parseHttpsUrlArray(raw: string | null | undefined, label: string): string[] {
  if (!raw) return []
  let arr: unknown
  try {
    arr = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(arr)) return []
  return arr
    .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    .map(u => assertHttpsUrl(u, label))
}

function extractVideoUrl(result: any): string | null {
  const data = result?.data && typeof result.data === 'object' ? result.data : result
  const output = data?.output && typeof data.output === 'object' ? data.output : null
  const media = output?.media
  if (Array.isArray(media)) {
    const videoItem = media.find(
      (item: any) =>
        item &&
        typeof item === 'object' &&
        typeof item.url === 'string' &&
        item.url.trim() &&
        (!item.type || item.type === 'video'),
    )
    if (videoItem?.url) return videoItem.url
  }
  if (typeof output?.url === 'string' && output.url.trim()) return output.url
  if (typeof data?.video_url === 'string' && data.video_url.trim()) return data.video_url
  return null
}

function extractDuration(result: any): number | undefined {
  const data = result?.data && typeof result.data === 'object' ? result.data : result
  const output = data?.output && typeof data.output === 'object' ? data.output : null
  if (typeof output?.duration === 'number') return output.duration
  const media = output?.media
  if (Array.isArray(media) && typeof media[0]?.duration === 'number') {
    return media[0].duration
  }
  if (typeof data?.duration === 'number') return data.duration
  return undefined
}

export class BeatAPIVideoAdapter implements VideoProviderAdapter {
  provider = 'beatapi'

  buildGenerateRequest(config: AIConfig, record: VideoGenerationRecord): ProviderRequest {
    const model = (record.model || config.model || DEFAULT_VIDEO_MODEL).trim()
    const contract = resolveContract(model)
    const prompt = (record.prompt || '').trim()
    if (!prompt) {
      throw new Error('BeatAPI 视频生成需要非空 prompt')
    }

    if (record.referenceFileUrl?.trim() || record.referenceLinkUrl?.trim()) {
      // BeatAPI 视频任务接口不接受通用文件/外链参考字段，提交前直接 fail-closed 报错，严禁静默丢弃后按纯文本计费
      throw new Error(`BeatAPI ${model} 不支持参考文件（referenceFileUrl）或参考链接（referenceLinkUrl）输入`)
    }

    const firstFrame = record.firstFrameUrl?.trim()
      ? assertHttpsUrl(record.firstFrameUrl, '首帧图片')
      : (record.imageUrl?.trim() ? assertHttpsUrl(record.imageUrl, '参考图片') : '')
    const lastFrame = record.lastFrameUrl?.trim()
      ? assertHttpsUrl(record.lastFrameUrl, '尾帧图片')
      : ''

    const refImages = parseHttpsUrlArray(record.referenceImageUrls, '参考图片')
    const refVideos = parseHttpsUrlArray(record.referenceVideoUrls, '参考视频')
    const refAudios = parseHttpsUrlArray(record.referenceAudioUrls, '参考音频')

    const normalizedResolution = this.normalizeResolution(record.resolution, contract)
    const body: Record<string, any> = {
      model,
      prompt,
      duration: this.normalizeDuration(record.duration, contract),
      resolution: normalizedResolution,
      aspect_ratio: this.normalizeAspectRatio(record.aspectRatio, contract),
      generate_audio: record.generateAudio !== 0 && record.generateAudio !== false,
    }

    // Kling 4.5 Preview 在 480p 分辨率下后端强制要求 draft: true
    if (model.startsWith('kling-v4.5') && normalizedResolution === '480p') {
      body.draft = true
    }

    if (contract.supportsSeed && typeof record.seed === 'number' && Number.isInteger(record.seed)) {
      body.seed = record.seed
    }

    const hasReferences = refImages.length > 0 || refVideos.length > 0 || refAudios.length > 0
    const frameInputs = [firstFrame, lastFrame].filter(Boolean)

    if (hasReferences) {
      if (!contract.supportsReferences) {
        // 严禁静默丢弃多余参考素材后按纯文本任务计费提交，直接 fail-closed 报错
        throw new Error(`BeatAPI ${model} 不支持多模态参考素材（reference_images/videos/audios），请改用首尾帧或切换支持多参考的模型`)
      }
      // 多模态参考模式：将首帧并入 reference_images 避免与 images 字段冲突
      const mergedRefImages = [...refImages]
      for (const f of frameInputs) {
        if (!mergedRefImages.includes(f)) mergedRefImages.unshift(f)
      }
      if (mergedRefImages.length > contract.maxRefImages) {
        throw new Error(`BeatAPI ${model} 参考图片不能超过 ${contract.maxRefImages} 张`)
      }
      if (refVideos.length > contract.maxRefVideos) {
        throw new Error(`BeatAPI ${model} 参考视频不能超过 ${contract.maxRefVideos} 个`)
      }
      if (refAudios.length > contract.maxRefAudios) {
        throw new Error(`BeatAPI ${model} 参考音频不能超过 ${contract.maxRefAudios} 个`)
      }
      if (mergedRefImages.length > 0) body.reference_images = mergedRefImages
      if (refVideos.length > 0) body.reference_videos = refVideos
      if (refAudios.length > 0) body.reference_audios = refAudios
    } else if (frameInputs.length > 0) {
      if (contract.supportsFrames) {
        body.images = frameInputs.slice(0, 2)
      } else if (contract.supportsReferences) {
        // 如 muse-video-2 不接受 images 字段，统一映射到 reference_images
        body.reference_images = frameInputs
      }
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/v1', '/videos/tasks'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body,
    }
  }

  parseGenerateResponse(result: any): VideoGenResponse {
    const data = result?.data && typeof result.data === 'object' ? result.data : result
    const taskId = typeof data?.id === 'string' ? data.id : (typeof result?.task_id === 'string' ? result.task_id : undefined)
    if (taskId) {
      return { isAsync: true, taskId }
    }
    const videoUrl = extractVideoUrl(result)
    if (videoUrl) {
      return { isAsync: false, videoUrl, duration: extractDuration(result) }
    }
    throw new Error('No task ID or video URL in BeatAPI response')
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    return {
      url: joinProviderUrl(config.baseUrl, '/v1', `/tasks/${encodeURIComponent(taskId)}`),
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: undefined,
    }
  }

  parsePollResponse(result: any): VideoPollResponse {
    const data = result?.data && typeof result.data === 'object' ? result.data : result
    const status = String(data?.status || '').toLowerCase()

    if (status === 'succeeded') {
      return {
        status: 'completed',
        videoUrl: extractVideoUrl(result) || undefined,
        duration: extractDuration(result),
      }
    }
    if (status === 'failed' || status === 'canceled' || status === 'cancelled') {
      const code = data?.error_code || data?.error?.code
      const msg = data?.error_message || data?.error?.message || data?.error || 'BeatAPI video generation failed'
      const prefix = code ? `[${sanitizeMessage(code)}] ` : ''
      return {
        status: 'failed',
        error: `${prefix}${sanitizeMessage(msg)}`,
      }
    }
    if (status === 'queued' || status === 'pending') {
      return { status: 'pending' }
    }
    return { status: 'processing' }
  }

  extractVideoUrl(result: any): string | null {
    return extractVideoUrl(result)
  }

  private normalizeDuration(duration: number | null | undefined, contract: VideoModelContract): number {
    const parsed = Math.round(Number(duration ?? contract.defaultDuration))
    if (!Number.isFinite(parsed) || parsed <= 0) return contract.defaultDuration
    return Math.min(contract.maxDuration, Math.max(contract.minDuration, parsed))
  }

  private normalizeResolution(resolution: string | null | undefined, contract: VideoModelContract): string {
    const raw = (resolution || '').trim().toLowerCase()
    const matched = contract.resolutions.find(r => r.toLowerCase() === raw)
    return matched || contract.defaultResolution
  }

  private normalizeAspectRatio(aspectRatio: string | null | undefined, contract: VideoModelContract): string {
    const raw = (aspectRatio || '').trim()
    if (raw && contract.aspectRatios.includes(raw)) return raw
    return contract.defaultAspectRatio
  }
}

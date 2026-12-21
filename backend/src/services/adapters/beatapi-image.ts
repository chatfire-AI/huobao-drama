/**
 * BeatAPI 图片生成 Adapter
 * 端点: POST /v1/images/tasks -> 异步轮询 GET /v1/tasks/{task_id}
 * 支持 Muse Image 2 (`muse-image-2`)、Nano Banana 3 (`nano-banana-3` / `nano-banana-3-beta`) 等图片模型
 *
 * 注意:
 * - 参考图仅支持公网 HTTPS URL（`^https://`），如传入本地 data URL 将明确报错提示开启媒体中转，严禁在日志或报错中泄露 Base64 或 API Key。
 */
import type {
  ImageProviderAdapter,
  ProviderRequest,
  AIConfig,
  ImageGenerationRecord,
  ImageGenResponse,
  ImagePollResponse,
} from './types'
import { joinProviderUrl } from './url'

const DEFAULT_IMAGE_MODEL = 'muse-image-2'

const MUSE_IMAGE_ASPECTS = new Set(['auto', '1:1', '16:9', '9:16', '4:3', '3:4'])
const NANO_BANANA_ASPECTS = new Set([
  '1:1', '1:4', '1:8', '2:3', '3:2', '3:4', '4:1', '4:3',
  '4:5', '5:4', '8:1', '9:16', '16:9', '21:9', 'auto',
])
const NANO_BANANA_RESOLUTIONS = new Set(['1K', '2K', '4K', '8K'])

function sanitizeMessage(raw: unknown): string {
  const text = typeof raw === 'string'
    ? raw
    : (raw && typeof raw === 'object' ? JSON.stringify(raw) : String(raw || ''))
  return text
    .replace(/data:[^;\s]+;base64,[A-Za-z0-9+/=]+/gi, '[redacted-data-url]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[redacted-key]')
    .slice(0, 500)
}

function parseHttpsReferenceImages(raw?: string | null): string[] {
  if (!raw) return []
  let items: unknown[]
  try {
    const parsed = JSON.parse(raw)
    items = Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
  const urls: string[] = []
  for (const item of items) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    if (/^data:/i.test(trimmed)) {
      throw new Error('BeatAPI 图片参考素材仅支持公网 HTTPS URL，请先在设置中配置媒体中转或公网地址')
    }
    if (!/^https:\/\//i.test(trimmed)) {
      throw new Error('BeatAPI 图片参考素材必须为有效的 https:// URL')
    }
    urls.push(trimmed)
  }
  return urls
}

function deriveAspectRatio(size?: string | null, allowed: ReadonlySet<string> = MUSE_IMAGE_ASPECTS): string {
  const raw = (size || '').trim()
  if (!raw) return 'auto'
  if (allowed.has(raw)) return raw
  const match = raw.match(/^(\d+)\s*[xX×]\s*(\d+)$/)
  if (!match) return 'auto'
  const w = Number(match[1])
  const h = Number(match[2])
  if (!w || !h) return 'auto'
  const ratio = w / h
  const allCandidates: Array<[string, number]> = [
    ['1:1', 1],
    ['16:9', 16 / 9],
    ['9:16', 9 / 16],
    ['4:3', 4 / 3],
    ['3:4', 3 / 4],
    ['3:2', 3 / 2],
    ['2:3', 2 / 3],
    ['21:9', 21 / 9],
  ]
  const candidates = allCandidates.filter(([label]) => allowed.has(label))
  let best = 'auto'
  let bestDiff = Infinity
  for (const [label, target] of candidates) {
    const diff = Math.abs(ratio - target)
    if (diff < bestDiff) {
      bestDiff = diff
      best = label
    }
  }
  return best
}

function deriveResolution(size?: string | null): string | undefined {
  const raw = (size || '').trim().toUpperCase()
  if (!raw) return undefined
  if (NANO_BANANA_RESOLUTIONS.has(raw)) return raw
  const match = raw.match(/^(\d+)\s*X\s*(\d+)$/)
  if (!match) return undefined
  const maxDim = Math.max(Number(match[1]), Number(match[2]))
  if (maxDim >= 3840) return '4K'
  if (maxDim >= 1920) return '2K'
  return '1K'
}

function extractMediaUrl(result: any): string | null {
  const data = result?.data && typeof result.data === 'object' ? result.data : result
  const output = data?.output && typeof data.output === 'object' ? data.output : null
  const media = output?.media
  if (Array.isArray(media)) {
    const imageItem = media.find(
      (item: any) =>
        item &&
        typeof item === 'object' &&
        typeof item.url === 'string' &&
        item.url.trim() &&
        (!item.type || item.type === 'image'),
    )
    if (imageItem?.url) return imageItem.url
  }
  if (typeof output?.url === 'string' && output.url.trim()) return output.url
  if (typeof data?.image_url === 'string' && data.image_url.trim()) return data.image_url
  return null
}

export class BeatAPIImageAdapter implements ImageProviderAdapter {
  provider = 'beatapi'

  buildGenerateRequest(config: AIConfig, record: ImageGenerationRecord): ProviderRequest {
    const model = (record.model || config.model || DEFAULT_IMAGE_MODEL).trim()
    const prompt = (record.prompt || '').trim()
    if (!prompt) {
      throw new Error('BeatAPI 图片生成需要非空 prompt')
    }

    const isMuse = model.startsWith('muse-image')
    const isNanoBanana = model.startsWith('nano-banana')
    const allowedAspects = isNanoBanana ? NANO_BANANA_ASPECTS : MUSE_IMAGE_ASPECTS
    const maxRefs = isNanoBanana ? 14 : 10

    const refs = parseHttpsReferenceImages(record.referenceImages)
    if (refs.length > maxRefs) {
      throw new Error(`BeatAPI ${model} 最多支持 ${maxRefs} 张参考图，当前 ${refs.length} 张`)
    }

    const body: Record<string, any> = {
      model,
      prompt,
      aspect_ratio: deriveAspectRatio(record.size, allowedAspects),
    }

    if (refs.length > 0) {
      body.images = refs
    }

    // muse-image-2 不接受 resolution 字段；nano-banana-3 / nano-banana-3-beta 支持 1K/2K/4K/8K
    if (!isMuse && isNanoBanana) {
      const resolution = deriveResolution(record.size)
      if (resolution) body.resolution = resolution
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/v1', '/images/tasks'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body,
    }
  }

  parseGenerateResponse(result: any): ImageGenResponse {
    const data = result?.data && typeof result.data === 'object' ? result.data : result
    const taskId = typeof data?.id === 'string' ? data.id : (typeof result?.task_id === 'string' ? result.task_id : undefined)
    if (taskId) {
      return { isAsync: true, taskId }
    }
    const imageUrl = extractMediaUrl(result)
    if (imageUrl) {
      return { isAsync: false, imageUrl }
    }
    throw new Error('No task ID or image URL in BeatAPI response')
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

  parsePollResponse(result: any): ImagePollResponse {
    const data = result?.data && typeof result.data === 'object' ? result.data : result
    const status = String(data?.status || '').toLowerCase()

    if (status === 'succeeded') {
      return {
        status: 'completed',
        imageUrl: extractMediaUrl(result) || undefined,
      }
    }
    if (status === 'failed' || status === 'canceled' || status === 'cancelled') {
      const code = data?.error_code || data?.error?.code
      const msg = data?.error_message || data?.error?.message || data?.error || 'BeatAPI image generation failed'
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

  extractImageUrl(result: any): string | null {
    return extractMediaUrl(result)
  }

  extractImageBase64(_result: any): { data: string; mimeType: string } | null {
    return null
  }
}

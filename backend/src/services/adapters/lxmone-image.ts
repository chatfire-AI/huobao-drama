/**
 * lxmone.xyz 图片生成 Adapter（opt-in 第三方统一网关）
 *
 * 官方文档: https://lxmone.xyz/docs/
 * 固定默认 Base URL: https://lxmone.xyz/v1
 * 文生图端点: POST /v1/images/generations
 * 参考生图端点: POST /v1/images/edits（支持公网 HTTPS URL JSON 或 multipart/form-data image[] 上传）
 * 异步轮询端点: GET /v1/images/tasks/{task_id}
 */
import type {
  AIConfig,
  ImageGenerationRecord,
  ImageGenResponse,
  ImagePollResponse,
  ImageProviderAdapter,
  ProviderRequest,
} from './types'
import { joinProviderUrl } from './url'
import { parseDataUrl } from '../../utils/storage.js'

export const LXMONE_DEFAULT_BASE_URL = 'https://lxmone.xyz/v1'
export const LXMONE_IMAGE_MODELS = ['seedream-5.5', 'nano-banana-3', 'gpt-image-2.6'] as const
const DEFAULT_MODEL = 'seedream-5.5'

/** 校验并归一化 lxmone.xyz 固定 Base URL，阻止非 HTTPS 或跨主机凭据泄漏 */
export function resolveLxmoneBaseUrl(raw?: string | null): string {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return LXMONE_DEFAULT_BASE_URL
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('lxmone.xyz Base URL 格式无效，仅支持 https://lxmone.xyz/v1')
  }
  const pathname = parsed.pathname.replace(/\/+$/, '')
  if (
    parsed.protocol !== 'https:'
    || parsed.hostname.toLowerCase() !== 'lxmone.xyz'
    || parsed.port !== ''
    || parsed.username !== ''
    || parsed.password !== ''
    || parsed.search !== ''
    || parsed.hash !== ''
    || (pathname !== '' && pathname !== '/v1')
  ) {
    throw new Error('lxmone.xyz 仅支持固定 HTTPS 地址 https://lxmone.xyz/v1')
  }
  return LXMONE_DEFAULT_BASE_URL
}

const TERMINAL_FAILURE_STATUSES = new Set([
  'failed',
  'unverified',
  'cancelled',
  'canceled',
  'expired',
  'rejected',
])

function isHttpsUrl(raw: string): boolean {
  try {
    return new URL(raw).protocol === 'https:'
  } catch {
    return false
  }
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

export class LxmoneImageAdapter implements ImageProviderAdapter {
  provider = 'lxmone'

  buildGenerateRequest(config: AIConfig, record: ImageGenerationRecord): ProviderRequest {
    const baseUrl = resolveLxmoneBaseUrl(config.baseUrl)
    const model = (record.model || config.model || DEFAULT_MODEL).trim()
    const prompt = (record.prompt || '').trim()
    if (!model) {
      throw new Error('lxmone.xyz 图片生成需要指定模型 ID')
    }
    if (!prompt) {
      throw new Error('lxmone.xyz 图片生成需要提供提示词')
    }

    const size = this.normalizeSize(record.size, model)
    const refs = this.parseReferenceImages(record.referenceImages)
    if (refs.length > 0) {
      return this.buildEditsRequest(baseUrl, config.apiKey, model, prompt, size, refs)
    }

    return {
      url: joinProviderUrl(baseUrl, '/v1', '/images/generations'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: {
        model,
        prompt,
        size,
        n: 1,
        response_format: 'url',
      },
      redirect: 'error',
    }
  }

  private parseReferenceImages(raw?: string | null): string[] {
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string').map(item => item.trim()).filter(Boolean)
        : []
    } catch {
      return []
    }
  }

  private buildEditsRequest(
    baseUrl: string,
    apiKey: string,
    model: string,
    prompt: string,
    size: string,
    refs: string[],
  ): ProviderRequest {
    const allHttps = refs.every(ref => isHttpsUrl(ref))
    if (allHttps) {
      return {
        url: joinProviderUrl(baseUrl, '/v1', '/images/edits'),
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: {
          model,
          prompt,
          images: refs,
          size,
          n: 1,
          response_format: 'url',
        },
        redirect: 'error',
      }
    }

    const form = new FormData()
    form.append('model', model)
    form.append('prompt', prompt)
    form.append('size', size)
    form.append('n', '1')

    let appended = 0
    for (const ref of refs) {
      const parsed = parseDataUrl(ref)
      if (!parsed) {
        throw new Error('lxmone.xyz 图片编辑参考图仅支持公网 HTTPS URL 或图片 data URL')
      }
      const buffer = Buffer.from(parsed.data, 'base64')
      const ext = parsed.mimeType === 'image/png' ? 'png' : parsed.mimeType === 'image/webp' ? 'webp' : 'jpg'
      form.append('image[]', new Blob([buffer], { type: parsed.mimeType }), `reference-${++appended}.${ext}`)
    }
    if (!appended) {
      throw new Error('lxmone.xyz 图片编辑缺少有效的参考图片')
    }

    return {
      url: joinProviderUrl(baseUrl, '/v1', '/images/edits'),
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
      },
      body: form,
      redirect: 'error',
    }
  }

  private normalizeSize(size: string | null | undefined, model: string): string {
    const trimmed = String(size || '').trim().toLowerCase()
    if (!trimmed) return '1024x1024'
    if (trimmed === 'auto') return 'auto'

    const match = trimmed.match(/^(\d+)x(\d+)$/)
    if (!match) return trimmed

    const rawWidth = Number(match[1])
    const rawHeight = Number(match[2])
    if (!rawWidth || !rawHeight) return '1024x1024'

    if (/^gpt-image-2(?:\.|$|-)/i.test(model)) {
      const width = this.roundToMultiple(Math.min(4096, Math.max(256, rawWidth)), 16)
      const height = this.roundToMultiple(Math.min(4096, Math.max(256, rawHeight)), 16)
      return `${width}x${height}`
    }

    return `${rawWidth}x${rawHeight}`
  }

  private roundToMultiple(value: number, multiple: number): number {
    return Math.max(multiple, Math.round(value / multiple) * multiple)
  }

  parseGenerateResponse(result: any): ImageGenResponse {
    const status = String(result?.status || '').trim().toLowerCase()
    if (TERMINAL_FAILURE_STATUSES.has(status)) {
      throw new Error(extractErrorMessage(result, `lxmone.xyz image task ${status}`))
    }

    const imageUrl = result?.data?.[0]?.url || result?.image_url || result?.url
    if (typeof imageUrl === 'string' && imageUrl.trim()) {
      const clean = imageUrl.trim()
      if (!isHttpsUrl(clean)) {
        throw new Error('lxmone.xyz returned a non-HTTPS image URL')
      }
      return { isAsync: false, imageUrl: clean }
    }

    if (result?.data?.[0]?.b64_json) {
      return { isAsync: false, imageUrl: undefined }
    }

    const taskId = result?.task_id ?? result?.id ?? result?.request_id
    if (taskId != null && String(taskId).trim()) {
      return { isAsync: true, taskId: String(taskId).trim() }
    }

    throw new Error(extractErrorMessage(result, 'No image URL or task ID in lxmone.xyz response'))
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    const baseUrl = resolveLxmoneBaseUrl(config.baseUrl)
    return {
      url: joinProviderUrl(baseUrl, '/v1', `/images/tasks/${encodeURIComponent(taskId)}`),
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: undefined,
      redirect: 'error',
    }
  }

  parsePollResponse(result: any): ImagePollResponse {
    const status = String(result?.status || '').trim().toLowerCase()
    if (status === 'completed' || status === 'succeeded') {
      const imageUrl = this.extractImageUrl(result)
      if (imageUrl) {
        if (!isHttpsUrl(imageUrl)) {
          return { status: 'failed', error: 'lxmone.xyz returned a non-HTTPS image URL' }
        }
        return { status: 'completed', imageUrl }
      }
      if (this.extractImageBase64(result)) {
        return { status: 'completed' }
      }
      return { status: 'failed', error: 'lxmone.xyz image task completed without an image URL' }
    }

    if (TERMINAL_FAILURE_STATUSES.has(status)) {
      return {
        status: 'failed',
        error: extractErrorMessage(result, `lxmone.xyz image generation ${status}`),
      }
    }

    if (status === 'queued' || status === 'pending') {
      return { status: 'pending' }
    }

    return { status: 'processing' }
  }

  extractImageUrl(result: any): string | null {
    const candidate = result?.data?.[0]?.url || result?.image_url || result?.url || null
    return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null
  }

  extractImageBase64(result: any): { data: string; mimeType: string } | null {
    const b64 = result?.data?.[0]?.b64_json
    if (typeof b64 === 'string' && b64.trim()) {
      return { data: b64.trim(), mimeType: 'image/png' }
    }
    return null
  }
}

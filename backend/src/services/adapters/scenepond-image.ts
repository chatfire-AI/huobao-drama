/**
 * Scenepond 异步图片生成 Adapter (POST /v1/tasks -> GET /v1/tasks/{task_id} -> GET /v1/tasks/{task_id}/artifacts)
 *
 * 支持 Seedream 5.5、Nano Banana 3 (1K/2K/4K)、GPT Image 2.6 等多模态生图与参考生图模型。
 * 本地参考图由 generation.ts 归一化为 data:image/*;base64,... 后直传 image_urls，无需配置公网地址或 OSS。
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

const DEFAULT_IMAGE_MODEL = 'bytedance/seedream/v5.5/text-to-image'

function parseReferenceImages(raw?: string | null): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is string => typeof item === 'string')
      .map(item => item.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

function sizeToAspectRatio(size?: string | null): string | undefined {
  if (!size) return undefined
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec(size.trim())
  if (!match) return undefined
  const w = Number(match[1])
  const h = Number(match[2])
  if (!w || !h) return undefined
  const ratio = w / h
  if (Math.abs(ratio - 1) < 0.08) return '1:1'
  if (Math.abs(ratio - 16 / 9) < 0.12) return '16:9'
  if (Math.abs(ratio - 9 / 16) < 0.08) return '9:16'
  if (Math.abs(ratio - 4 / 3) < 0.1) return '4:3'
  if (Math.abs(ratio - 3 / 4) < 0.1) return '3:4'
  if (ratio > 2.0) return '21:9'
  return w > h ? '16:9' : '9:16'
}

function adaptImageModelForReferences(model: string, hasRefs: boolean): string {
  const trimmed = model.trim()
  if (hasRefs && trimmed.endsWith('/text-to-image') && !trimmed.startsWith('recraft/')) {
    return trimmed.replace(/\/text-to-image$/, '/edit')
  }
  return trimmed
}

function extractTaskPayload(result: any): any {
  if (result && typeof result === 'object') {
    if (result.task_id) return result
    if (result.data && typeof result.data === 'object' && result.data.task_id) {
      return result.data
    }
  }
  return result || {}
}

function resolveArtifactUrl(baseUrl: string, rawUrl?: string | null): string | null {
  const cleaned = String(rawUrl || '').trim()
  if (!cleaned) return null
  if (/^https?:\/\//i.test(cleaned)) return cleaned
  if (cleaned.startsWith('/')) {
    try {
      const origin = new URL(joinProviderUrl(baseUrl, '/v1', '/tasks')).origin
      return `${origin}${cleaned}`
    } catch {
      return cleaned
    }
  }
  return cleaned
}

export class ScenepondImageAdapter implements ImageProviderAdapter {
  provider = 'scenepond'

  buildGenerateRequest(config: AIConfig, record: ImageGenerationRecord): ProviderRequest {
    const refs = parseReferenceImages(record.referenceImages)
    const rawModel = String(record.model || config.model || DEFAULT_IMAGE_MODEL).trim()
    const model = adaptImageModelForReferences(rawModel, refs.length > 0)
    const prompt = String(record.prompt || '').trim()
    if (!prompt && refs.length === 0) {
      throw new Error('Scenepond 图片生成需要提供 prompt 或参考图')
    }

    const parameters: Record<string, unknown> = {}
    if (prompt) parameters.prompt = prompt
    const aspectRatio = sizeToAspectRatio(record.size)
    if (aspectRatio) parameters.aspect_ratio = aspectRatio
    if (refs.length > 0) {
      parameters.image_urls = refs
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/v1', '/tasks'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: {
        model,
        parameters,
      },
    }
  }

  parseGenerateResponse(result: any): ImageGenResponse {
    const task = extractTaskPayload(result)
    const taskId = typeof task.task_id === 'string' ? task.task_id.trim() : ''
    if (taskId) {
      return { isAsync: true, taskId }
    }
    const directUrl = this.extractImageUrl(result)
    if (directUrl) {
      return { isAsync: false, imageUrl: directUrl }
    }
    throw new Error('Scenepond 未返回 task_id')
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    return {
      url: joinProviderUrl(config.baseUrl, '/v1', `/tasks/${encodeURIComponent(taskId)}`),
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: undefined,
    }
  }

  buildArtifactsRequest(config: AIConfig, taskId: string): ProviderRequest {
    return {
      url: joinProviderUrl(config.baseUrl, '/v1', `/tasks/${encodeURIComponent(taskId)}/artifacts`),
      method: 'GET',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: undefined,
    }
  }

  parsePollResponse(result: any): ImagePollResponse {
    const task = extractTaskPayload(result)
    const status = String(task.status || '').trim().toLowerCase()
    if (status === 'succeeded' || status === 'success') {
      return {
        status: 'completed',
        imageUrl: this.extractImageUrl(result) || undefined,
      }
    }
    if (['failed', 'failure', 'cancelled', 'canceled', 'expired', 'timeout'].includes(status)) {
      const err = task.error && typeof task.error === 'object' ? task.error : {}
      const code = err.code ? `[${err.code}] ` : ''
      const msg = err.message || task.fail_reason || 'Scenepond image task failed'
      return {
        status: 'failed',
        error: `${code}${msg}`,
      }
    }
    if (status === 'submitting' || status === 'queued' || status === 'pending') {
      return { status: 'pending' }
    }
    return { status: 'processing' }
  }

  extractImageUrl(result: any, baseUrl = 'https://open.scenepond.ai'): string | null {
    const artifacts = Array.isArray(result?.artifacts)
      ? result.artifacts
      : Array.isArray(result?.data?.artifacts)
        ? result.data.artifacts
        : null
    if (artifacts && artifacts.length > 0) {
      const matched = artifacts.find((item: any) => item?.type === 'image' && item?.content_url) || artifacts[0]
      if (matched?.content_url) {
        return resolveArtifactUrl(baseUrl, matched.content_url)
      }
    }
    const fallback = result?.data?.[0]?.url || result?.image_url || result?.url
    return fallback ? resolveArtifactUrl(baseUrl, fallback) : null
  }

  extractImageBase64(_result: any): { data: string; mimeType: string } | null {
    return null
  }
}

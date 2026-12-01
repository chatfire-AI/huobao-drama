/**
 * 火山引擎 Ark Seedream 图片生成 Adapter
 * 端点: /api/v3/images/generations (注意 /api/v3 前缀)
 * 支持 Seedream 4.0 / 4.5 / 5.0 / 5.5（含参考图生图与多图参考）
 * 响应格式: { data: [{ url: "..." }] } 或 { data: [{ b64_json: "..." }] }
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

export class VolcEngineImageAdapter implements ImageProviderAdapter {
  provider = 'volcengine'

  buildGenerateRequest(config: AIConfig, record: ImageGenerationRecord): ProviderRequest {
    // 火山引擎使用 seedream 系列模型（默认 Seedream 5.5）
    const model = record.model || config.model || 'doubao-seedream-5-5-261028'

    const body: any = {
      model,
      prompt: record.prompt,
      size: this.normalizeSize(record.size),
      watermark: false,
    }

    // 参考图输入（单张传 string，多张传 string[]，兼容 Ark Seedream 4.5/5.0/5.5）
    const refs = this.parseReferenceImages(record.referenceImages)
    if (refs.length === 1) {
      body.image = refs[0]
    } else if (refs.length > 1) {
      body.image = refs
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/api/v3', '/images/generations'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body,
    }
  }

  private parseReferenceImages(raw?: string | null): string[] {
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : []
    } catch {
      return []
    }
  }

  private normalizeSize(size?: string | null): string {
    const raw = (size || '').trim()
    if (!raw) return '2K'
    if (/^(1K|1\.5K|2K|4K)$/i.test(raw)) return raw.toUpperCase()
    const [w, h] = raw.toLowerCase().split('x').map(Number)
    if (!w || !h) return '2K'
    // Seedream 4.5 / 5.x 像素下限约 921600；若过小则按比例放大至 2K 档位
    if (w * h < 921600) {
      const scale = Math.sqrt(1920 * 1080 / (w * h))
      const nw = Math.round((w * scale) / 16) * 16
      const nh = Math.round((h * scale) / 16) * 16
      return `${nw}x${nh}`
    }
    return `${w}x${h}`
  }

  parseGenerateResponse(result: any): ImageGenResponse {
    // 火山引擎可能返回 task_id 进行轮询
    if (result.task_id || result.id) {
      return { isAsync: true, taskId: result.task_id || result.id }
    }
    // 同步返回
    const imageUrl = result.data?.[0]?.url || result.url
    if (imageUrl) {
      return { isAsync: false, imageUrl }
    }
    if (result.data?.[0]?.b64_json) {
      return { isAsync: false, imageUrl: undefined }
    }
    throw new Error('No image URL in response')
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    return {
      url: joinProviderUrl(config.baseUrl, '/api/v3', `/images/generations/${taskId}`),
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: undefined,
    }
  }

  parsePollResponse(result: any): ImagePollResponse {
    const status = result.status
    if (status === 'succeeded') {
      return {
        status: 'completed',
        imageUrl: result.data?.[0]?.url || result.image_url,
      }
    }
    if (status === 'failed') {
      // 上游 error 可能是对象 { code, message }，规范成字符串
      const err = result.error
      const msg = typeof err === 'string' ? err : (err?.message || JSON.stringify(err) || 'Generation failed')
      const code = err && typeof err === 'object' && err.code ? `[${err.code}] ` : ''
      return { status: 'failed', error: `${code}${msg}` }
    }
    return { status: status || 'processing' }
  }

  extractImageUrl(result: any): string | null {
    return result.data?.[0]?.url || result.image_url || null
  }

  extractImageBase64(result: any): { data: string; mimeType: string } | null {
    const b64 = result?.data?.[0]?.b64_json
    if (b64) {
      return { data: b64, mimeType: 'image/png' }
    }
    return null
  }
}

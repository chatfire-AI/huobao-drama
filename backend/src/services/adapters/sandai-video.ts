/**
 * Sand.ai（MAGI-2）视频生成 Adapter
 * 端点: POST /api/v3/contents/generations/tasks -> { id }
 * 轮询: GET  /api/v3/contents/generations/tasks/{task_id} -> { status, content: { video_url }, duration, resolution }
 *
 * 协议兼容方舟多模态任务结构（独立 /sandai 厂商前缀）：
 * - 支持 magi-2（前缀匹配）
 * - 支持文生视频、图生视频（单图无 role）、首尾帧（first_frame / last_frame）、
 *   多模态参考生视频（reference_image / reference_video / reference_audio，素材全免费）
 * - 分辨率固定 1080p，时长 4~30 秒整数，默认开启原生同步音频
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

const MAGI_MODEL_PREFIX = 'magi-2'
const DEFAULT_MODEL = 'magi-2'
const VALID_RATIOS = new Set(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'])
const I2V_VALID_RATIOS = new Set(['16:9', '9:16', '1:1', '4:3', '3:4'])
const REF_LIMITS = { images: 9, videos: 3, audios: 3 } as const

function parseUrlArray(raw?: string | null): string[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.filter((u): u is string => typeof u === 'string' && Boolean(u.trim())).map(u => u.trim()) : []
  } catch {
    return []
  }
}

export class SandaiVideoAdapter implements VideoProviderAdapter {
  provider = 'sandai'

  buildGenerateRequest(config: AIConfig, record: VideoGenerationRecord): ProviderRequest {
    const model = (record.model || config.model || DEFAULT_MODEL).trim()
    if (!model.toLowerCase().startsWith(MAGI_MODEL_PREFIX)) {
      throw new Error(`Sand.ai 仅支持 MAGI-2 系列模型（magi-2*），当前: ${model}`)
    }

    const prompt = (record.prompt || '').trim()
    const firstFrame = (record.firstFrameUrl || record.imageUrl || '').trim()
    const lastFrame = (record.lastFrameUrl || '').trim()
    const refImages = parseUrlArray(record.referenceImageUrls)
    const refVideos = parseUrlArray(record.referenceVideoUrls)
    const refAudios = parseUrlArray(record.referenceAudioUrls)

    if (refImages.length > REF_LIMITS.images || refVideos.length > REF_LIMITS.videos || refAudios.length > REF_LIMITS.audios) {
      throw new Error(`MAGI-2 参考素材超限：图片≤${REF_LIMITS.images}、视频≤${REF_LIMITS.videos}、音频≤${REF_LIMITS.audios}`)
    }
    if (lastFrame && !firstFrame) {
      throw new Error('MAGI-2 尾帧必须与首帧同时传入')
    }
    if (!prompt && !firstFrame && !refImages.length && !refVideos.length && !refAudios.length) {
      throw new Error('MAGI-2 需要至少提供提示词或参考素材')
    }

    const content: any[] = []
    if (prompt) content.push({ type: 'text', text: prompt })

    const isPureSingleImageI2V = Boolean(firstFrame) && !lastFrame && !refImages.length && !refVideos.length && !refAudios.length
    if (firstFrame) {
      content.push(isPureSingleImageI2V
        ? { type: 'image_url', image_url: { url: firstFrame } }
        : { type: 'image_url', image_url: { url: firstFrame }, role: 'first_frame' })
    }
    if (lastFrame) {
      content.push({ type: 'image_url', image_url: { url: lastFrame }, role: 'last_frame' })
    }
    for (const url of refImages) {
      content.push({ type: 'image_url', image_url: { url }, role: 'reference_image' })
    }
    for (const url of refVideos) {
      content.push({ type: 'video_url', video_url: { url }, role: 'reference_video' })
    }
    for (const url of refAudios) {
      content.push({ type: 'audio_url', audio_url: { url }, role: 'reference_audio' })
    }

    const hasFrameInput = Boolean(firstFrame || lastFrame)
    const body: any = {
      model,
      content,
      ratio: this.normalizeRatio(record.aspectRatio, hasFrameInput),
      duration: this.normalizeDuration(record.duration),
      resolution: '1080p',
      generate_audio: record.generateAudio !== 0 && record.generateAudio !== false,
    }

    return {
      url: joinProviderUrl(config.baseUrl, '/api/v3', '/contents/generations/tasks'),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body,
    }
  }

  parseGenerateResponse(result: any): VideoGenResponse {
    if (result?.id) {
      return { isAsync: true, taskId: String(result.id) }
    }
    const videoUrl = result?.video_url || result?.content?.video_url || result?.data?.video_url
    if (videoUrl) {
      return { isAsync: false, videoUrl }
    }
    throw new Error('MAGI-2 响应中缺少任务 id 或 video_url')
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    return {
      url: joinProviderUrl(config.baseUrl, '/api/v3', `/contents/generations/tasks/${encodeURIComponent(taskId)}`),
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.apiKey}`,
      },
      body: undefined,
    }
  }

  parsePollResponse(result: any): VideoPollResponse {
    const status = String(result?.status || '').toLowerCase()
    if (status === 'succeeded') {
      const videoUrl = result?.content?.video_url || result?.video_url || result?.data?.video_url
      const duration = typeof result?.duration === 'number'
        ? result.duration
        : (typeof result?.content?.duration === 'number' ? result.content.duration : undefined)
      return {
        status: 'completed',
        videoUrl,
        duration,
      }
    }
    if (status === 'failed' || status === 'cancelled' || status === 'expired') {
      const err = result?.error
      const msg = typeof err === 'string'
        ? err
        : (err?.message || (err ? JSON.stringify(err) : '') || (status === 'expired' ? 'MAGI-2 任务已过期' : 'MAGI-2 视频生成失败'))
      const code = err && typeof err === 'object' && err.code ? `[${err.code}] ` : ''
      return { status: 'failed', error: `${code}${msg}` }
    }
    if (status === 'queued') return { status: 'pending' }
    return { status: 'processing' }
  }

  extractVideoUrl(result: any): string | null {
    return result?.content?.video_url || result?.video_url || result?.data?.video_url || null
  }

  private normalizeDuration(duration?: number | null): number {
    const parsed = Math.round(Number(duration || 5))
    if (!Number.isFinite(parsed) || parsed <= 0) return 5
    // MAGI-2 支持 4~30 秒整数
    return Math.min(30, Math.max(4, parsed))
  }

  private normalizeRatio(ratio?: string | null, hasFrameInput = false): string {
    const value = String(ratio || '').trim()
    const allowed = hasFrameInput ? I2V_VALID_RATIOS : VALID_RATIOS
    return allowed.has(value) ? value : '16:9'
  }
}

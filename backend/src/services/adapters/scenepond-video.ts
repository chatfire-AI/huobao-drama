/**
 * Scenepond 异步视频生成 Adapter (POST /v1/tasks -> GET /v1/tasks/{task_id} -> GET /v1/tasks/{task_id}/artifacts)
 *
 * 支持主力模型族：
 * - Seedance 2.5 (scenepond-js/seedance-2.5/*, bytedance/seedance-2.5/*, scenepond-js/seedance-2.5-flash/*)
 * - HappyWan 最长 45 秒一镜到底口型同步 (alibaba/happywan-jh/*, alibaba/happywan/*, alibaba/happywan-prime/*)
 * - Wan 3.0 (alibaba/wan-3.0/*) 与 MiniMax H3 (minimax/h3*)
 */
import type {
  AIConfig,
  ProviderRequest,
  VideoGenerationRecord,
  VideoGenResponse,
  VideoPollResponse,
  VideoProviderAdapter,
} from './types'
import { joinProviderUrl } from './url'

const DEFAULT_VIDEO_MODEL = 'scenepond-js/seedance-2.5/text-to-video'
const VALID_RATIOS = new Set(['adaptive', '16:9', '4:3', '1:1', '3:4', '9:16', '21:9'])

function parseUrlArray(raw?: string | null): string[] {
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

function cleanStr(value?: string | null): string {
  return String(value || '').trim()
}

function booleanValue(value: number | boolean | null | undefined, fallback: boolean): boolean {
  if (value === null || value === undefined) return fallback
  return value !== false && value !== 0
}

function adaptVideoModelForInputs(
  rawModel: string,
  hasFirstOrLastFrame: boolean,
  hasMultiRefs: boolean,
): string {
  const model = rawModel.trim() || DEFAULT_VIDEO_MODEL
  const slashMatch = /^(.*)\/(text-to-video|image-to-video|reference-to-video)$/.exec(model)
  if (!slashMatch) return model
  const family = slashMatch[1]
  if (hasMultiRefs && !family.startsWith('minimax/') && !family.startsWith('lightricks/')) {
    return `${family}/reference-to-video`
  }
  if (hasFirstOrLastFrame) {
    return `${family}/image-to-video`
  }
  return model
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

export class ScenepondVideoAdapter implements VideoProviderAdapter {
  provider = 'scenepond'

  buildGenerateRequest(config: AIConfig, record: VideoGenerationRecord): ProviderRequest {
    const firstFrame = cleanStr(record.firstFrameUrl || record.imageUrl)
    const lastFrame = cleanStr(record.lastFrameUrl)
    const refImages = parseUrlArray(record.referenceImageUrls)
    const refVideos = parseUrlArray(record.referenceVideoUrls)
    const refAudios = parseUrlArray(record.referenceAudioUrls)

    const configuredModel = cleanStr(record.model || config.model || DEFAULT_VIDEO_MODEL)
    const model = adaptVideoModelForInputs(
      configuredModel,
      Boolean(firstFrame || lastFrame),
      refImages.length > 0 || refVideos.length > 0 || refAudios.length > 0,
    )

    const isHappyWan = model.includes('happywan')
    const isWan3 = model.startsWith('alibaba/wan-3.0')
    const isMinimax = model.startsWith('minimax/h3')
    const isJsOrJh =
      model.startsWith('scenepond-js/') ||
      model.startsWith('scenepond-cs/') ||
      model.startsWith('scenepond-ms/') ||
      model.startsWith('alibaba/happywan-jh/')

    let prompt = cleanStr(record.prompt)
    if (isHappyWan || isWan3) {
      prompt = prompt.replace(/@图片(\d+)/g, '图$1')
    }

    if (!prompt && !firstFrame && !lastFrame && refImages.length === 0 && refVideos.length === 0) {
      throw new Error('Scenepond 视频生成需要至少提供 prompt 或参考画面')
    }

    const parameters: Record<string, unknown> = {}
    if (prompt) parameters.prompt = prompt

    // 时长范围：HappyWan 支持最长 45 秒整场长镜头，其余模型上限 15~30 秒
    const rawDuration = Number(record.duration)
    if (Number.isFinite(rawDuration) && rawDuration > 0) {
      const maxDuration = isHappyWan ? 45 : model.includes('seedance-2.0') || isMinimax ? 15 : 30
      const minDuration = isWan3 ? 2 : 4
      parameters.duration = Math.min(Math.max(minDuration, Math.round(rawDuration)), maxDuration)
    }

    // 分辨率适配
    const rawRes = cleanStr(record.resolution)
    if (rawRes) {
      if (isMinimax) {
        const map: Record<string, string> = {
          '480p': '480P',
          '720p': '768P',
          '1080p': model.startsWith('minimax/h3/') ? '2K' : '1080P',
        }
        parameters.resolution = map[rawRes.toLowerCase()] || rawRes.toUpperCase()
      } else if (isWan3) {
        parameters.resolution = rawRes.toUpperCase()
      } else if (
        (model.includes('seedance-2.5-flash') || model.includes('seedance-2.0-mini')) &&
        rawRes.toLowerCase() === '1080p'
      ) {
        parameters.resolution = '720p'
      } else {
        parameters.resolution = rawRes.toLowerCase()
      }
    }

    // 画幅比例
    const rawRatio = cleanStr(record.aspectRatio)
    if (rawRatio && VALID_RATIOS.has(rawRatio)) {
      const skipRatio =
        (isMinimax && model.endsWith('/image-to-video')) ||
        (rawRatio === 'adaptive' && (isJsOrJh || isMinimax))
      if (!skipRatio) {
        parameters.aspect_ratio = rawRatio
      }
    }

    // 原生音频开关：Wan 3.0 使用 audio；标准 Seedance / HappyWan 使用 generate_audio；JS/JH 线路默认原生带音画
    const wantAudio = booleanValue(record.generateAudio, true)
    if (isWan3) {
      parameters.audio = wantAudio
    } else if (!isJsOrJh && !isMinimax) {
      parameters.generate_audio = wantAudio
    }

    if (record.seed !== null && record.seed !== undefined) {
      const seed = Number(record.seed)
      if (Number.isInteger(seed) && seed >= 0) {
        parameters.seed = seed
      }
    }

    if (firstFrame) {
      if (isWan3) {
        parameters.start_image_url = firstFrame
        if (lastFrame) parameters.end_image_url = lastFrame
      } else {
        parameters.image_url = firstFrame
        if (lastFrame) parameters.end_image_url = lastFrame
      }
    } else if (lastFrame) {
      parameters.end_image_url = lastFrame
    }

    if (refImages.length > 0) parameters.image_urls = refImages
    if (refVideos.length > 0) parameters.video_urls = refVideos
    if (refAudios.length > 0) parameters.audio_urls = refAudios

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

  parseGenerateResponse(result: any): VideoGenResponse {
    const task = extractTaskPayload(result)
    const taskId = typeof task.task_id === 'string' ? task.task_id.trim() : ''
    if (taskId) {
      return { isAsync: true, taskId }
    }
    const directUrl = this.extractVideoUrl(result)
    if (directUrl) {
      return { isAsync: false, videoUrl: directUrl }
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

  parsePollResponse(result: any): VideoPollResponse {
    const task = extractTaskPayload(result)
    const status = String(task.status || '').trim().toLowerCase()
    if (status === 'succeeded' || status === 'success') {
      return {
        status: 'completed',
        videoUrl: this.extractVideoUrl(result) || undefined,
      }
    }
    if (['failed', 'failure', 'cancelled', 'canceled', 'expired', 'timeout'].includes(status)) {
      const err = task.error && typeof task.error === 'object' ? task.error : {}
      const code = err.code ? `[${err.code}] ` : ''
      const msg = err.message || task.fail_reason || 'Scenepond video task failed'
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

  extractVideoUrl(result: any, baseUrl = 'https://open.scenepond.ai'): string | null {
    const artifacts = Array.isArray(result?.artifacts)
      ? result.artifacts
      : Array.isArray(result?.data?.artifacts)
        ? result.data.artifacts
        : null
    if (artifacts && artifacts.length > 0) {
      const matched = artifacts.find((item: any) => item?.type === 'video' && item?.content_url) || artifacts[0]
      if (matched?.content_url) {
        return resolveArtifactUrl(baseUrl, matched.content_url)
      }
    }
    const fallback = result?.video_url || result?.content?.video_url || result?.url
    return fallback ? resolveArtifactUrl(baseUrl, fallback) : null
  }
}

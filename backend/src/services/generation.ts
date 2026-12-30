/**
 * 统一生成任务服务 — 图片/视频生成共用 sys_task 表与同一条生命周期：
 * 创建(processing) → 适配器构建请求 → 同步完成或异步轮询 → 下载落盘 → 回写业务表
 */
import { db, getInsertId, schema } from '../db/index.js'
import { and, desc, eq, gt, isNull, type SQL } from 'drizzle-orm'
import fs from 'node:fs'
import { getAbsolutePath } from '../utils/storage.js'
import { downloadVideo, parseRetryAfterMs, safeTaskError } from './video-download.js'
import { fetchWithConnectRetry } from '../utils/http-client.js'
import { prepareReferenceAudio, resolveReferenceAudioUrls } from './reference-audio.js'
import { isMediaRelayReady, uploadLocalMediaToRelay } from './media-relay.js'
import { getActiveConfig, getConfigById } from './ai.js'
import { now } from '../utils/response.js'
import { downloadFile, fetchImageAsCompressedDataUrl, generateImageThumb, readImageAsCompressedDataUrl, readImageAsDataUrl, saveBase64Image } from '../utils/storage.js'
import { extractVideoPoster } from '../utils/video-poster.js'
import { getImageAdapter, getVideoAdapter } from './adapters/registry.js'
import { isLxmoneContentFallbackUrl, LxmoneVideoAdapter } from './adapters/lxmone-video.js'
import type { AIConfig } from './adapters/types.js'
import { calculateFiremuxImageCost, calculateFiremuxVideoCost, isFiremuxBaseUrl, type FiremuxCostResult } from './firemux-pricing.js'
import { signPublicStaticUrl } from '../middleware/auth.js'
import { buildChannelKey, defaultConcurrencyLimit, isChannelTaskActive, scheduleChannelTask } from './task-queue.js'
import { logTaskError, logTaskPayload, logTaskProgress, logTaskStart, logTaskSuccess, logTaskWarn, redactUrl } from '../utils/task-logger.js'

type TaskType = 'image' | 'video'

const activeTasks = new Set<number>()
const videoSubmissions = new Set<number>()

function enqueueGenerationTask(id: number, type: TaskType, config: AIConfig, job: () => Promise<void>) {
  if (activeTasks.has(id) || isChannelTaskActive(id)) return
  const limit = config.maxConcurrency ?? defaultConcurrencyLimit(type)
  const channelKey = buildChannelKey(type, config.provider, config.id)
  scheduleChannelTask(
    channelKey,
    limit,
    id,
    async () => {
      activeTasks.add(id)
      try {
        await job()
      } catch (error) {
        await failTask(id, safeTaskError(error))
      } finally {
        activeTasks.delete(id)
      }
    },
    async () => {
      await db.update(schema.sysTask)
        .set({ stage: 'submitting', updatedAt: now() })
        .where(eq(schema.sysTask.id, id))
    },
  )
}

const taskLabel = (type: TaskType) => (type === 'image' ? 'ImageTask' : 'VideoTask')

// 轮询节奏：图片 5s×120（上限 10 分钟）；视频采用阶梯间隔（前 6 次 5s 快检，随后 10s，3 分钟后 15s）
const POLL_PROFILES: Record<TaskType, { attempts: number; intervalMs: number; maxDurationMs: number | null }> = {
  image: { attempts: 120, intervalMs: 5000, maxDurationMs: 600_000 },
  video: { attempts: 300, intervalMs: 10_000, maxDurationMs: null },
}

function getPollDelayMs(type: TaskType, attemptIndex: number, baseIntervalMs: number): number {
  if (type !== 'video') return baseIntervalMs
  if (attemptIndex < 6) return 5_000
  if (attemptIndex < 24) return 10_000
  return 15_000
}

interface GenerateImageParams {
  storyboardId?: number
  dramaId?: number
  sceneId?: number
  characterId?: number
  stylingId?: number
  propId?: number
  prompt: string
  model?: string
  size?: string
  referenceImages?: string[]
  frameType?: string
  configId?: number
}

interface GenerateVideoParams {
  storyboardId?: number
  dramaId?: number
  prompt: string
  model?: string
  referenceMode?: string
  imageUrl?: string
  firstFrameUrl?: string
  lastFrameUrl?: string
  referenceImageUrls?: string[]
  referenceVideoUrls?: string[]
  referenceAudioUrls?: string[]
  referenceFileUrl?: string
  referenceLinkUrl?: string
  generateAudio?: boolean
  duration?: number
  aspectRatio?: string
  resolution?: string
  seed?: number
  promptExtend?: boolean
  watermark?: boolean
  configId?: number
  forceNew?: boolean
}

export async function generateImage(params: GenerateImageParams): Promise<number> {
  // 指定配置（集锁定）可能已停用/删除/厂商收敛，失效时回退到当前启用配置，避免生成被旧引用卡死
  const config = params.configId
    ? (await getConfigById(params.configId)) ?? await getActiveConfig('image')
    : await getActiveConfig('image')
  if (!config) throw new Error('未配置图片模型，请先到「设置」页添加并启用 AI 服务')

  const id = await createTask('image', config, {
    storyboardId: params.storyboardId,
    dramaId: params.dramaId,
    sceneId: params.sceneId,
    characterId: params.characterId,
    stylingId: params.stylingId,
    propId: params.propId,
    prompt: params.prompt,
    model: params.model || config.model,
  }, {
    size: params.size || '1920x1080',
    frameType: params.frameType,
    stylingId: params.stylingId,
    referenceImages: params.referenceImages,
  })

  logTaskStart('ImageTask', 'enqueue', {
    id,
    provider: config.provider,
    storyboardId: params.storyboardId,
    sceneId: params.sceneId,
    characterId: params.characterId,
    frameType: params.frameType,
    model: params.model || config.model,
  })
  logTaskPayload('ImageTask', 'enqueue params', {
    id,
    config: { provider: config.provider, model: config.model, baseUrl: config.baseUrl },
    params,
  })
  return id
}

export async function generateVideo(params: GenerateVideoParams): Promise<number> {
  const storyboardId = params.storyboardId
  if (storyboardId && videoSubmissions.has(storyboardId)) throw new Error('该分镜正在提交任务，请勿重复点击')
  if (storyboardId) videoSubmissions.add(storyboardId)
  try {
    if (storyboardId) {
      const [latest] = await db.select().from(schema.sysTask).where(and(eq(schema.sysTask.type, 'video'), eq(schema.sysTask.storyboardId, storyboardId)))
        .orderBy(desc(schema.sysTask.id)).limit(1)
      if (latest?.status === 'processing') throw new Error('该分镜已有运行中的任务，请等待结果')
      if (latest?.status === 'failed' && params.forceNew !== true) throw new Error('请先恢复原任务；重新生成需确认可能再次计费')
    }
    // 指定配置（集锁定）可能已停用/删除/厂商收敛，失效时回退到当前启用配置
    const config = params.configId
      ? (await getConfigById(params.configId)) ?? await getActiveConfig('video')
      : await getActiveConfig('video')
    if (!config) throw new Error('未配置视频模型，请先到「设置」页添加并启用 AI 服务')

    params.referenceAudioUrls = await prepareReferenceAudio(params.referenceAudioUrls, config.provider)

    const id = await createTask('video', config, {
      storyboardId: params.storyboardId,
      dramaId: params.dramaId,
      prompt: params.prompt,
      model: params.model || config.model,
    }, {
      referenceMode: params.referenceMode || 'reference',
      imageUrl: params.imageUrl,
      firstFrameUrl: params.firstFrameUrl,
      lastFrameUrl: params.lastFrameUrl,
      referenceImageUrls: params.referenceImageUrls,
      referenceVideoUrls: params.referenceVideoUrls,
      referenceAudioUrls: params.referenceAudioUrls,
      referenceFileUrl: params.referenceFileUrl,
      referenceLinkUrl: params.referenceLinkUrl,
      generateAudio: params.generateAudio === false ? 0 : 1,
      duration: params.duration,
      aspectRatio: params.aspectRatio,
      // 统一存为项目内部格式，各适配器再转换为官方大小写与枚举。
      resolution: normalizeStoredVideoResolution(params.resolution),
      seed: params.seed,
      promptExtend: params.promptExtend,
      watermark: params.watermark,
    })

    logTaskStart('VideoTask', 'enqueue', {
      id,
      provider: config.provider,
      storyboardId: params.storyboardId,
      dramaId: params.dramaId,
      referenceMode: params.referenceMode || 'reference',
      duration: params.duration || 5,
    })
    logTaskPayload('VideoTask', 'enqueue params', {
      id,
      config: { provider: config.provider, model: config.model, baseUrl: config.baseUrl },
      params,
    })
    return id
  } finally {
    if (storyboardId) videoSubmissions.delete(storyboardId)
  }
}

async function estimateTaskFiremuxCost(
  type: TaskType,
  baseUrl: string | null | undefined,
  model: string | null | undefined,
  params: Record<string, any>,
  extra?: {
    duration?: number | null
    rawResult?: any
    responseHeaders?: Headers | null
  },
): Promise<FiremuxCostResult | null> {
  if (!isFiremuxBaseUrl(baseUrl) || !model) return null
  try {
    if (type === 'image') {
      return await calculateFiremuxImageCost({
        baseUrl,
        model,
        size: typeof params.size === 'string' ? params.size : undefined,
        quality: typeof params.quality === 'string' ? params.quality : undefined,
        count: 1,
        usageMetadata: extra?.rawResult?.usageMetadata || extra?.rawResult?.usage_metadata || null,
        responseHeaders: extra?.responseHeaders || null,
      })
    }
    const refVideos = Array.isArray(params.referenceVideoUrls) ? params.referenceVideoUrls : []
    return await calculateFiremuxVideoCost({
      baseUrl,
      model,
      duration: extra?.duration ?? params.resultDuration ?? params.duration ?? 5,
      resolution: typeof params.resolution === 'string' ? params.resolution : undefined,
      aspectRatio: typeof params.aspectRatio === 'string' ? params.aspectRatio : undefined,
      hasVideoInput: refVideos.length > 0,
      usage: extra?.rawResult?.usage || extra?.rawResult?.task?.usage || null,
      responseHeaders: extra?.responseHeaders || null,
    })
  } catch {
    return null
  }
}

async function createTask(
  type: TaskType,
  config: AIConfig,
  fields: {
    storyboardId?: number
    dramaId?: number
    sceneId?: number
    characterId?: number
    stylingId?: number
    propId?: number
    prompt: string
    model?: string | null
  },
  params: Record<string, unknown>,
): Promise<number> {
  const ts = now()
  const initialCost = await estimateTaskFiremuxCost(type, config.baseUrl, fields.model || config.model, params)
  const res = await db.insert(schema.sysTask).values({
    type,
    ...fields,
    provider: config.provider,
    configId: config.id,
    configBaseUrl: config.baseUrl,
    stage: 'queued',
    params: JSON.stringify(params),
    costInfo: initialCost ? JSON.stringify(initialCost) : null,
    status: 'processing',
    createdAt: ts,
    updatedAt: ts,
  })

  const id = getInsertId(res)
  enqueueGenerationTask(id, type, config, () => processTask(id, config))
  return id
}

function parseTaskParams(raw: string | null | undefined): Record<string, any> {
  if (!raw) return {}
  try {
    return JSON.parse(raw) || {}
  } catch {
    return {}
  }
}

async function processTask(id: number, config: AIConfig) {
  try {
    const [record] = await db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id))
    if (!record) return
    const type = record.type as TaskType
    const label = taskLabel(type)
    const params = parseTaskParams(record.params)
    logTaskProgress(label, 'build-request', {
      id,
      provider: config.provider,
      storyboardId: record.storyboardId,
      sceneId: record.sceneId,
      characterId: record.characterId,
    })

    let url: string, method: string, headers: Record<string, string>, body: unknown
    let redirect: RequestRedirect | undefined
    let singleAttempt = false

    if (type === 'image') {
      const adapter = getImageAdapter(config.provider)
      const resolvedReferenceImages = await normalizeReferenceImages(params.referenceImages)
      ;({ url, method, headers, body, redirect } = adapter.buildGenerateRequest(config, {
        id: record.id,
        model: record.model,
        prompt: record.prompt,
        size: params.size,
        frameType: params.frameType,
        referenceImages: resolvedReferenceImages.length ? JSON.stringify(resolvedReferenceImages) : null,
      }))
    } else {
      const adapter = getVideoAdapter(config.provider)
      const requiresPublicImages = config.provider.toLowerCase() === 'lxmone'
      const resolvedImageUrl = requiresPublicImages
        ? await resolvePublicMediaUrl(params.imageUrl, 'image')
        : await normalizeVideoReferenceUrl(params.imageUrl)
      const resolvedFirstFrameUrl = requiresPublicImages
        ? await resolvePublicMediaUrl(params.firstFrameUrl, 'image')
        : await normalizeVideoReferenceUrl(params.firstFrameUrl)
      const resolvedLastFrameUrl = requiresPublicImages
        ? await resolvePublicMediaUrl(params.lastFrameUrl, 'image')
        : await normalizeVideoReferenceUrl(params.lastFrameUrl)
      const resolvedReferenceImageUrls = requiresPublicImages
        ? await resolvePublicMediaUrls(params.referenceImageUrls, 'image')
        : await normalizeVideoReferenceUrls(params.referenceImageUrls)
      // 视频使用公网地址或云存储临时中转；短音色按厂商能力使用 data URL 或公网/中转地址。
      const resolvedReferenceVideoUrls = await resolvePublicMediaUrls(params.referenceVideoUrls, 'video')
      const resolvedReferenceAudioUrls = await resolveReferenceAudioUrls(params.referenceAudioUrls, config.provider)
      const resolvedReferenceFileUrl = await resolvePublicMediaUrl(params.referenceFileUrl, 'file')
      const built = adapter.buildGenerateRequest(config, {
        id: record.id,
        model: record.model,
        prompt: record.prompt,
        referenceMode: params.referenceMode,
        imageUrl: resolvedImageUrl,
        firstFrameUrl: resolvedFirstFrameUrl,
        lastFrameUrl: resolvedLastFrameUrl,
        referenceImageUrls: resolvedReferenceImageUrls.length ? JSON.stringify(resolvedReferenceImageUrls) : null,
        referenceVideoUrls: resolvedReferenceVideoUrls.length ? JSON.stringify(resolvedReferenceVideoUrls) : null,
        referenceAudioUrls: resolvedReferenceAudioUrls.length ? JSON.stringify(resolvedReferenceAudioUrls) : null,
        referenceFileUrl: resolvedReferenceFileUrl,
        referenceLinkUrl: params.referenceLinkUrl,
        generateAudio: params.generateAudio,
        duration: params.duration,
        aspectRatio: params.aspectRatio,
        resolution: params.resolution,
        seed: params.seed,
        promptExtend: params.promptExtend,
        watermark: params.watermark,
      })
      url = built.url
      method = built.method
      headers = built.headers
      body = built.body
      redirect = built.redirect
      singleAttempt = built.singleAttempt === true
    }

    logTaskProgress(label, 'request', {
      id,
      provider: config.provider,
      method,
      url: redactUrl(url),
      model: record.model,
    })

    const isMultipart = body instanceof FormData
    logTaskPayload(label, 'request payload', {
      id, method, url, headers,
      // multipart 表单（如 OpenAI /v1/images/edits）无法 JSON 化，记录字段摘要
      body: isMultipart ? `[multipart/form-data: ${[...(body as FormData).keys()].join(', ')}]` : body,
    })

    // 建连前网络故障（UND_ERR_CONNECT_TIMEOUT/DNS/拒绝连接）安全退避重试并支持 Firemux .com <-> .cn 自动容灾；
    // 上游 429 速率限制自适应指数退避重试（解析 Retry-After，最多重试 3 次）；
    // singleAttempt 请求（如 lxmone 计费视频创建）严格单次提交，不自动重试。
    let resp!: Response
    const maxSubmitAttempts = singleAttempt ? 1 : 4
    const serializedBody = isMultipart ? (body as FormData) : JSON.stringify(body)
    for (let attempt = 0; attempt < maxSubmitAttempts; attempt++) {
      resp = await fetchWithConnectRetry(
        url,
        {
          method,
          headers,
          body: serializedBody,
          ...(redirect ? { redirect } : {}),
          signal: AbortSignal.timeout(600_000),
        },
        {
          maxRetries: singleAttempt ? 0 : 2,
          backoffMs: [800, 2_500],
          allowFiremuxFailover: !singleAttempt,
          onRetry: ({ attempt: retryAttempt, delayMs, codes, failover, nextUrl }) => {
            logTaskWarn(label, 'connect-retry', {
              id,
              provider: config.provider,
              attempt: retryAttempt,
              delayMs,
              codes,
              failover,
              nextUrl: redactUrl(nextUrl),
            })
          },
        },
      )
      if (resp.status !== 429 || attempt === maxSubmitAttempts - 1) break
      const retryAfterMs = parseRetryAfterMs(resp.headers.get('Retry-After'), 30_000)
      const waitMs = retryAfterMs !== null && retryAfterMs > 0
        ? retryAfterMs
        : [2_000, 5_000, 10_000][attempt] ?? 10_000
      logTaskWarn(label, 'rate-limited-retry', { id, provider: config.provider, attempt: attempt + 1, waitMs })
      await new Promise(r => setTimeout(r, waitMs))
    }

    // Firemux 在响应头提供内部任务编号；即使 JSON 响应体中断也能查询原任务。
    const gatewayTaskId = resp.headers.get('X-Firemux-Task-Id') || resp.headers.get('X-Huobao-Task-Id')
    if (type === 'video' && gatewayTaskId) {
      await markPolling(id, gatewayTaskId)
      record.taskId = gatewayTaskId
    }

    if (!resp.ok) throw new Error(`API error ${resp.status}: ${await resp.text()}`)
    const result = await resp.json() as any
    logTaskPayload(label, 'response payload', { id, provider: config.provider, result })

    if (type === 'image') {
      const adapter = getImageAdapter(config.provider)
      const { isAsync, taskId, imageUrl } = adapter.parseGenerateResponse(result)

      if (!isAsync && imageUrl) {
        logTaskProgress(label, 'sync-complete', { id, imageUrl })
        await handleImageComplete(record, imageUrl, { rawResult: result, responseHeaders: resp.headers })
        return
      }

      if (!isAsync && !imageUrl) {
        // 同步模式但无 URL（Gemini 等返回 base64）
        const b64 = adapter.extractImageBase64(result)
        if (b64) {
          logTaskProgress(label, 'sync-base64-complete', { id, mimeType: b64.mimeType })
          await handleImageCompleteBase64(record, b64.data, b64.mimeType, { rawResult: result, responseHeaders: resp.headers })
          return
        }
        throw new Error('No image URL or base64 data in response')
      }

      await markPolling(id, taskId)
      await pollTask(record, config, taskId!)
      return
    }

    const adapter = getVideoAdapter(config.provider)
    const { isAsync, taskId, videoUrl, duration } = adapter.parseGenerateResponse(result)
    if (taskId) {
      await markPolling(id, taskId)
      record.taskId = taskId
    }

    if (!isAsync && videoUrl) {
      logTaskProgress(label, 'sync-complete', { id, videoUrl })
      await handleVideoComplete(record, videoUrl, duration ?? params.duration, { rawResult: result, responseHeaders: resp.headers, config, taskId })
      return
    }

    await markPolling(id, taskId)
    await pollTask(record, config, taskId!)
  } catch (err: any) {
    const [current] = await db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id))
    const uncertain = current?.type === 'video' && !current.taskId && !current.resultUrl
      && (err instanceof TypeError || /timeout|abort|No task_id|API error 5/i.test(err.message))
    await failTask(id, safeTaskError(err), uncertain ? 'submission_unknown' : undefined)
  }
}

async function markPolling(id: number, taskId: string | undefined) {
  await db.update(schema.sysTask)
    .set({ taskId, stage: 'polling', status: 'processing', updatedAt: now() })
    .where(eq(schema.sysTask.id, id))
  logTaskProgress('SysTask', 'poll-start', { id, taskId })
}

async function failTask(id: number, message: string, code?: string) {
  message = safeTaskError(message)
  logTaskError('SysTask', 'failed', { id, error: message })
  await db.update(schema.sysTask)
    .set({ status: 'failed', costInfo: null, errorMsg: safeTaskError(message), ...(code ? { errorCode: code } : {}), updatedAt: now() })
    .where(eq(schema.sysTask.id, id))
}

type SysTaskRecord = typeof schema.sysTask.$inferSelect

async function pollTask(record: SysTaskRecord, config: AIConfig, taskId: string) {
  const type = record.type as TaskType
  const label = taskLabel(type)
  const profile = POLL_PROFILES[type]
  const adapter = type === 'image' ? getImageAdapter(config.provider) : getVideoAdapter(config.provider)
  const startedAt = Date.now()
  let rateLimitStreak = 0
  let conflictStreak = 0

  for (let i = 0; i < profile.attempts; i++) {
    if (profile.maxDurationMs && Date.now() - startedAt >= profile.maxDurationMs) {
      await failTask(record.id, 'Timeout: Polling exceeded 10 minutes')
      return
    }
    await new Promise(r => setTimeout(r, getPollDelayMs(type, i, profile.intervalMs)))
    try {
      const { url, method, headers, redirect } = adapter.buildPollRequest(config, taskId)
      logTaskProgress(label, 'poll-request', {
        id: record.id,
        taskId,
        provider: config.provider,
        method,
        url: redactUrl(url),
        attempt: i + 1,
      })
      const remainingMs = profile.maxDurationMs
        ? Math.max(1_000, profile.maxDurationMs - (Date.now() - startedAt))
        : 600_000
      const resp = await fetchWithConnectRetry(
        url,
        {
          method,
          headers,
          ...(redirect ? { redirect } : {}),
          signal: AbortSignal.timeout(remainingMs),
        },
        { maxRetries: 1, backoffMs: [500], allowFiremuxFailover: config.provider.toLowerCase() !== 'lxmone' },
      )
      if (resp.status === 429) {
        const retryAfterMs = parseRetryAfterMs(resp.headers.get('Retry-After'), 60_000)
        const waitMs = retryAfterMs ?? ([5_000, 10_000, 20_000, 30_000][Math.min(rateLimitStreak, 3)] ?? 30_000)
        rateLimitStreak++
        logTaskWarn(label, 'poll-rate-limited', { id: record.id, taskId, provider: config.provider, waitMs })
        if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs))
        continue
      }
      if (resp.status === 409) {
        const retryAfterMs = parseRetryAfterMs(resp.headers.get('Retry-After'), 60_000)
        const waitMs = retryAfterMs ?? ([5_000, 10_000, 20_000, 30_000][Math.min(conflictStreak, 3)] ?? 30_000)
        conflictStreak++
        logTaskWarn(label, 'poll-conflict-backoff', { id: record.id, taskId, provider: config.provider, waitMs })
        if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs))
        continue
      }
      if (!resp.ok) continue
      rateLimitStreak = 0
      conflictStreak = 0
      const result = await resp.json() as any

      // 图片/视频 PollResponse 结构不同，这里统一按 any 取值后按 type 分支
      const pollResp: any = adapter.parsePollResponse(result)
      if (type === 'video' && pollResp.stage === 'transferring') {
        await db.update(schema.sysTask).set({ stage: 'transferring', updatedAt: now() }).where(eq(schema.sysTask.id, record.id))
      }

      if (pollResp.status === 'completed') {
        if (type === 'image') {
          if (pollResp.imageUrl) {
            logTaskSuccess(label, 'poll-complete', { id: record.id, taskId, imageUrl: pollResp.imageUrl })
            await handleImageComplete(record, pollResp.imageUrl, { rawResult: result, responseHeaders: resp.headers })
            return
          }
          if (adapter.provider === 'gemini' || adapter.provider === 'lxmone') {
            // Gemini / lxmone 可能返回 base64
            const b64 = (adapter as ReturnType<typeof getImageAdapter>).extractImageBase64(result)
            if (b64) {
              logTaskSuccess(label, 'poll-base64-complete', { id: record.id, taskId, mimeType: b64.mimeType })
              await handleImageCompleteBase64(record, b64.data, b64.mimeType, { rawResult: result, responseHeaders: resp.headers })
              return
            }
          }
        } else if (pollResp.videoUrl) {
          logTaskSuccess(label, 'poll-complete', { id: record.id, taskId, videoUrl: pollResp.videoUrl })
          await handleVideoComplete(record, pollResp.videoUrl, pollResp.duration, { rawResult: result, responseHeaders: resp.headers, config, taskId })
          return
        } else if (adapter instanceof LxmoneVideoAdapter) {
          const contentReq = adapter.buildContentRequest(config, taskId)
          logTaskSuccess(label, 'poll-complete-content-fallback', { id: record.id, taskId, contentUrl: redactUrl(contentReq.url) })
          await handleVideoComplete(record, contentReq.url, pollResp.duration, {
            rawResult: result,
            responseHeaders: resp.headers,
            config,
            taskId,
            useContentFallback: true,
          })
          return
        }
      }
      if (pollResp.status === 'failed') {
        // 上游明确失败（如内容审核拦截）属终态：立即落库，不重试不等待超时
        const deliveryFailed = /video_transfer_failed/.test(pollResp.error || '')
        if (deliveryFailed) await db.update(schema.sysTask).set({ stage: 'transferring' }).where(eq(schema.sysTask.id, record.id))
        await failTask(record.id, pollResp.error || 'Generation failed', deliveryFailed ? 'delivery_failed' : 'generation_failed')
        return
      }
    } catch (err: any) {
      const exhausted = i === profile.attempts - 1
        || (profile.maxDurationMs != null && Date.now() - startedAt >= profile.maxDurationMs)
      if (exhausted) {
        await failTask(record.id, `Timeout: ${err.message}`)
        return
      }
      logTaskWarn(label, 'poll-retry', { id: record.id, taskId, attempt: i + 1, error: err.message })
    }
  }
  await failTask(record.id, 'Timeout: polling attempts exhausted')
}

async function handleImageComplete(
  record: SysTaskRecord,
  imageUrl: string,
  meta?: { rawResult?: any; responseHeaders?: Headers | null },
) {
  const localPath = await downloadFile(imageUrl, 'images')
  // 列表页缩略图（前端按命名约定推导地址，失败不影响主流程）
  await generateImageThumb(localPath)

  const params = parseTaskParams(record.params)
  const cost = await estimateTaskFiremuxCost('image', record.configBaseUrl, record.model, params, meta)
  await db.update(schema.sysTask)
    .set({
      resultUrl: imageUrl,
      localPath,
      ...(cost ? { costInfo: JSON.stringify(cost) } : {}),
      status: 'completed',
      completedAt: now(),
      updatedAt: now(),
    })
    .where(eq(schema.sysTask.id, record.id))

  logTaskSuccess('ImageTask', 'downloaded', {
    id: record.id,
    provider: record.provider,
    localPath,
    ...(cost ? { costUsd: cost.cost_usd, costCny: cost.cost_cny } : {}),
  })

  await writeBackImageAssets(record, localPath)
}

async function handleImageCompleteBase64(
  record: SysTaskRecord,
  base64Data: string,
  mimeType: string,
  meta?: { rawResult?: any; responseHeaders?: Headers | null },
) {
  const localPath = await saveBase64Image(base64Data, mimeType, 'images')
  await generateImageThumb(localPath)

  const params = parseTaskParams(record.params)
  const cost = await estimateTaskFiremuxCost('image', record.configBaseUrl, record.model, params, meta)
  await db.update(schema.sysTask)
    .set({
      localPath,
      ...(cost ? { costInfo: JSON.stringify(cost) } : {}),
      status: 'completed',
      completedAt: now(),
      updatedAt: now(),
    })
    .where(eq(schema.sysTask.id, record.id))

  logTaskSuccess('ImageTask', 'saved-base64', {
    id: record.id,
    provider: record.provider,
    mimeType,
    localPath,
    ...(cost ? { costUsd: cost.cost_usd, costCny: cost.cost_cny } : {}),
  })

  await writeBackImageAssets(record, localPath)
}

// 图片完成后回写业务表：分镜(按 frameType)、角色造型卡、角色默认形象、场景、道具
export async function writeBackImageAssets(record: SysTaskRecord, localPath: string) {
  const params = parseTaskParams(record.params)
  if (record.storyboardId) {
    const frameType = imageFrameSlot(params.frameType)
    // 同一帧位上已有更新的生图任务时，旧任务不得覆盖新结果
    if (!await hasNewerImageTask(record, eq(schema.sysTask.storyboardId, record.storyboardId), frameType)) {
      const sbUpdate: Record<string, any> = { updatedAt: now() }
      if (frameType === 'first_frame') sbUpdate.firstFrameImage = localPath
      else if (frameType === 'last_frame') sbUpdate.lastFrameImage = localPath
      else sbUpdate.composedImage = localPath
      await db.update(schema.storyboards).set(sbUpdate).where(eq(schema.storyboards.id, record.storyboardId))
    }
  }
  const stylingId = record.stylingId ?? (Number.isInteger(params.stylingId) ? Number(params.stylingId) : null)
  if (stylingId) {
    if (!await hasNewerImageTask(record, eq(schema.sysTask.stylingId, stylingId))) {
      await db.update(schema.characterStylings)
        .set({ imageUrl: localPath, localPath, updatedAt: now() })
        .where(eq(schema.characterStylings.id, stylingId))
    }
  } else if (record.characterId && !await hasNewerImageTask(record, and(eq(schema.sysTask.characterId, record.characterId), isNull(schema.sysTask.stylingId))!)) {
    await db.update(schema.characters).set({ imageUrl: localPath, updatedAt: now() }).where(eq(schema.characters.id, record.characterId))
  }
  if (record.sceneId && !await hasNewerImageTask(record, eq(schema.sysTask.sceneId, record.sceneId))) {
    await db.update(schema.scenes).set({ imageUrl: localPath, status: 'completed', updatedAt: now() }).where(eq(schema.scenes.id, record.sceneId))
  }
  if (record.propId && !await hasNewerImageTask(record, eq(schema.sysTask.propId, record.propId))) {
    await db.update(schema.props).set({ imageUrl: localPath, updatedAt: now() }).where(eq(schema.props.id, record.propId))
  }
}

/** 分镜图片回写的帧位：首帧/尾帧/合成图写不同列，只有同帧位才互相覆盖 */
function imageFrameSlot(frameType: unknown): 'first_frame' | 'last_frame' | 'composed' {
  if (frameType === 'first_frame') return 'first_frame'
  if (frameType === 'last_frame') return 'last_frame'
  return 'composed'
}

/**
 * 同一资产上是否已有更新的生图任务。
 *
 * 视频回写（handleVideoComplete）已有等价保护：先发后至的旧任务不能覆盖用户后来生成的视频。
 * 图片回写原先没有：同一资产同时提交两次生图时，先完成的旧任务会把新结果覆盖回旧图。
 * 同一分镜的不同帧位写不同列，互不覆盖，仍各自回写。
 */
async function hasNewerImageTask(record: SysTaskRecord, condition: SQL<unknown>, frameType?: 'first_frame' | 'last_frame' | 'composed'): Promise<boolean> {
  const rows = await db.select({ id: schema.sysTask.id, params: schema.sysTask.params })
    .from(schema.sysTask)
    .where(and(eq(schema.sysTask.type, 'image'), gt(schema.sysTask.id, record.id), condition))
  if (!rows.length) return false
  if (!frameType) return true
  const conflicts = rows.some(row => imageFrameSlot(parseTaskParams(row.params).frameType) === frameType)
  if (conflicts) {
    logTaskProgress('ImageTask', 'writeback-skipped', {
      id: record.id,
      reason: 'newer-task-exists',
      frameType,
    })
  }
  return conflicts
}

async function downloadVideoForTask(
  record: SysTaskRecord,
  videoUrl: string,
  meta?: { config?: AIConfig; taskId?: string; useContentFallback?: boolean },
): Promise<string> {
  if (record.provider?.toLowerCase() !== 'lxmone') {
    return downloadVideo(videoUrl, record.id)
  }

  const adapter = getVideoAdapter('lxmone') as LxmoneVideoAdapter
  const isContentUrl = meta?.useContentFallback === true || isLxmoneContentFallbackUrl(videoUrl)

  if (!isContentUrl) {
    try {
      return await downloadVideo(videoUrl, record.id, {
        httpsOnly: true,
        manualRedirects: true,
      })
    } catch (directError) {
      const taskId = meta?.taskId || record.taskId
      if (!taskId) throw directError
      const config = meta?.config ?? await recoveryConfig(record)
      const contentReq = adapter.buildContentRequest(config, taskId)
      logTaskWarn('VideoTask', 'lxmone-content-fallback', {
        id: record.id,
        taskId,
        error: safeTaskError(directError),
      })
      return downloadVideo(contentReq.url, record.id, {
        headers: contentReq.headers,
        httpsOnly: true,
        manualRedirects: true,
      })
    }
  }

  const taskId = meta?.taskId || record.taskId
  if (!taskId) {
    throw new Error('lxmone.xyz /content 下载缺少任务 ID')
  }
  const config = meta?.config ?? await recoveryConfig(record)
  const contentReq = adapter.buildContentRequest(config, taskId)
  return downloadVideo(contentReq.url, record.id, {
    headers: contentReq.headers,
    httpsOnly: true,
    manualRedirects: true,
  })
}

async function handleVideoComplete(
  record: SysTaskRecord,
  videoUrl: string,
  duration: number | null | undefined,
  meta?: {
    rawResult?: any
    responseHeaders?: Headers | null
    config?: AIConfig
    taskId?: string
    useContentFallback?: boolean
  },
) {
  // 先落库地址与实际时长；后续下载失败仍可恢复，且不重新提交生成。
  const params: Record<string, any> = { ...parseTaskParams(record.params), resultDuration: duration }
  const cost = await estimateTaskFiremuxCost('video', record.configBaseUrl, record.model, params, {
    duration: duration ?? params.duration,
    rawResult: meta?.rawResult,
    responseHeaders: meta?.responseHeaders,
  })
  await db.update(schema.sysTask).set({
    resultUrl: videoUrl,
    params: JSON.stringify(params),
    ...(cost ? { costInfo: JSON.stringify(cost) } : {}),
    stage: 'downloading',
    status: 'processing',
    errorCode: null,
    errorMsg: null,
    updatedAt: now(),
  })
    .where(eq(schema.sysTask.id, record.id))
  try {
    const localPath = record.localPath && fs.existsSync(getAbsolutePath(record.localPath))
      ? record.localPath : await downloadVideoForTask(record, videoUrl, meta)
    await db.update(schema.sysTask).set({ localPath, stage: 'saving', updatedAt: now() }).where(eq(schema.sysTask.id, record.id))
    await extractVideoPoster(localPath)
    // 完成状态与业务回写原子提交；恢复旧任务不能覆盖用户后来生成的视频。
    db.transaction(tx => {
      const newer = record.storyboardId ? tx.select({ id: schema.sysTask.id }).from(schema.sysTask)
        .where(and(eq(schema.sysTask.storyboardId, record.storyboardId), eq(schema.sysTask.type, 'video'), gt(schema.sysTask.id, record.id))).get() : null
      if (record.storyboardId && !newer) tx.update(schema.storyboards)
        .set({ videoUrl: localPath, duration: duration || undefined, updatedAt: now() })
        .where(eq(schema.storyboards.id, record.storyboardId)).run()
      tx.update(schema.sysTask).set({
        localPath,
        ...(cost ? { costInfo: JSON.stringify(cost) } : {}),
        status: 'completed',
        stage: 'completed',
        errorCode: null,
        errorMsg: null,
        completedAt: now(),
        updatedAt: now(),
      }).where(eq(schema.sysTask.id, record.id)).run()
    })
    if (cost) {
      logTaskSuccess('VideoTask', 'firemux-cost', {
        id: record.id,
        model: cost.model,
        costUsd: cost.cost_usd,
        costCny: cost.cost_cny,
        breakdown: cost.breakdown,
      })
    }
  } catch (error) {
    await failTask(record.id, safeTaskError(error), 'delivery_failed')
  }
}

async function recoveryConfig(record: SysTaskRecord): Promise<AIConfig> {
  if (record.configId) {
    const config = await getConfigById(record.configId)
    if (config && config.provider === record.provider && config.baseUrl === record.configBaseUrl) return config
    throw new Error('原视频服务配置已删除、停用或地址变更，请恢复原配置')
  }
  // 旧任务只在同厂商唯一配置时恢复，绝不任意换服务商查询。
  const rows = (await db.select().from(schema.aiServiceConfigs)).filter(c => c.isActive && c.serviceType === 'video' && c.provider === record.provider)
  if (rows.length === 1) {
    const config = await getConfigById(rows[0].id)
    if (config) return config
  }
  throw new Error('历史任务无法确定原服务配置，请先核对配置')
}

export async function recoverVideoTask(id: number): Promise<void> {
  const [record] = await db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id))
  if (!record || record.type !== 'video') throw new Error('视频任务不存在')
  if (activeTasks.has(id) || record.status === 'completed') return
  if (!record.resultUrl && !record.taskId) throw new Error('未保存上游任务编号，请先核对上游记录，勿重复生成')
  if (record.errorCode === 'generation_failed') throw new Error('上游已确认生成失败，无法恢复原任务')
  // 在任何异步配置读取前获取锁，重复点击不会启动多个下载。
  activeTasks.add(id)
  try {
    const config = record.taskId && !record.resultUrl ? await recoveryConfig(record) : null
    await db.update(schema.sysTask).set({ status: 'processing', errorMsg: null, errorCode: null,
      stage: record.resultUrl ? 'downloading' : record.stage === 'transferring' || record.errorCode === 'delivery_failed' ? 'transferring' : 'polling', updatedAt: now() }).where(eq(schema.sysTask.id, id))
    void (async () => {
      if (record.resultUrl) {
        await handleVideoComplete(record, record.resultUrl, parseTaskParams(record.params).resultDuration)
        const [fresh] = await db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id))
        if (fresh?.status !== 'failed' || !record.taskId) return
        // 签名链接可能过期：重新查询原任务拿新地址。
      }
      const originalConfig = config ?? await recoveryConfig(record)
      // Firemux 的交付恢复是独立接口；只在其明确返回交付失败时调用。
      if (record.provider === 'minimax' && (record.errorCode === 'delivery_failed' || record.stage === 'transferring') && !record.resultUrl) {
        const req = getVideoAdapter('minimax').buildPollRequest(originalConfig, record.taskId!)
        const resp = await fetch(`${req.url}/recover`, { method: 'POST', headers: req.headers, signal: AbortSignal.timeout(30_000) })
        if (!resp.ok) throw new Error(`Video delivery recovery HTTP ${resp.status}`)
      }
      await markPolling(id, record.taskId!)
      await pollTask(record, originalConfig, record.taskId!)
    })().catch(error => failTask(id, safeTaskError(error), 'recovery_failed')).finally(() => activeTasks.delete(id))
  } catch (error) {
    activeTasks.delete(id)
    throw error
  }
}

export async function resumeInterruptedTasks() {
  const tasks = await db.select().from(schema.sysTask).where(eq(schema.sysTask.status, 'processing')).orderBy(desc(schema.sysTask.id))
  for (const task of tasks) {
    if (task.type === 'video' && (task.taskId || task.resultUrl)) {
      try { await recoverVideoTask(task.id) } catch (error) { await failTask(task.id, safeTaskError(error), 'recovery_failed') }
    } else if (task.stage === 'queued' && task.configId && !task.taskId && !task.resultUrl) {
      // 排队中尚未向上游发送请求即重启的任务：安全重新入队，不会重复计费
      const cfg = await getConfigById(task.configId)
      if (cfg) {
        enqueueGenerationTask(task.id, task.type as TaskType, cfg, () => processTask(task.id, cfg))
      } else {
        await failTask(task.id, '服务重启且原服务配置已停用，排队任务已取消', 'interrupted')
      }
    } else {
      await failTask(task.id, task.type === 'video' ? '服务中断，提交结果待确认，请先核对上游记录' : '服务重启，生成任务中断，请重试',
        task.type === 'video' ? 'submission_unknown' : 'interrupted')
    }
  }
}

// ─── 参考素材归一化 ───────────────────────────────────────────────

async function normalizeReferenceImages(refs: string[] | null | undefined): Promise<string[]> {
  if (!Array.isArray(refs) || !refs.length) return []

  const deduped = Array.from(
    new Set(
      refs
        .map((item) => String(item || '').trim())
        .filter(Boolean),
    ),
  )

  const normalized = await Promise.all(deduped.map(async (value) => {
    if (value.startsWith('data:image/')) return value
    if (value.startsWith('static/') || value.startsWith('/static/')) {
      const localPath = value.startsWith('/static/') ? value.slice(1) : value
      try {
        return await readImageAsCompressedDataUrl(localPath, {
          maxWidth: 768,
          maxHeight: 768,
          quality: 68,
        })
      } catch (err) {
        logTaskWarn('ImageTask', 'reference-read-failed', { path: localPath, error: (err as Error).message })
        return null
      }
    }
    // 远程 URL：下载压缩为 data URL，保证 multipart 上传（OpenAI edits）/ inline_data（Gemini）都可用
    if (/^https?:\/\//.test(value)) {
      try {
        return await fetchImageAsCompressedDataUrl(value, {
          maxWidth: 768,
          maxHeight: 768,
          quality: 68,
        })
      } catch (err) {
        logTaskWarn('ImageTask', 'reference-fetch-failed', { url: value, error: (err as Error).message })
        return null
      }
    }
    return value
  }))

  return normalized.filter((item): item is string => !!item).slice(0, 6)
}

async function normalizeVideoReferenceUrl(value: string | null | undefined): Promise<string | null> {
  const raw = String(value || '').trim()
  if (!raw) return null
  if (raw.startsWith('data:image/')) return raw
  if (raw.startsWith('static/') || raw.startsWith('/static/')) {
    const localPath = raw.startsWith('/static/') ? raw.slice(1) : raw
    try {
      // 视频参考图直接编码原文件，保留原始尺寸、格式、透明通道和画质。
      return readImageAsDataUrl(localPath)
    } catch (err) {
      logTaskWarn('VideoTask', 'reference-read-failed', { path: localPath, error: (err as Error).message })
      return null
    }
  }
  return raw
}

async function normalizeVideoReferenceUrls(refs: string[] | null | undefined): Promise<string[]> {
  if (!Array.isArray(refs) || !refs.length) return []
  const normalized = await Promise.all(
    Array.from(new Set(refs.map((item) => String(item || '').trim()).filter(Boolean))).map((item) => normalizeVideoReferenceUrl(item)),
  )
  return normalized.filter((item): item is string => !!item)
}

/**
 * 将参考视频/音频/文件解析为上游视频生成 API 可访问的 URL。
 * http(s)/dataURL 直通；本地 static 路径优先走 PUBLIC_BASE_URL，其次自动走 S3/R2/OSS/COS 云中转，
 * 两者均未配置时抛出可操作的中文指引。
 */
async function resolvePublicMediaUrl(value: string | null | undefined, kind: 'image' | 'video' | 'audio' | 'file'): Promise<string | null> {
  const raw = String(value || '').trim()
  if (!raw) return null
  if (raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('data:')) return raw
  if (raw.startsWith('static/') || raw.startsWith('/static/')) {
    const base = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '')
    if (base) {
      const p = raw.startsWith('/') ? raw : `/${raw}`
      return signPublicStaticUrl(`${base}${p}`)
    }
    if (isMediaRelayReady()) {
      return uploadLocalMediaToRelay(raw)
    }
    const label = kind === 'image' ? '图片' : kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '文件'
    throw new Error(
      `参考${label}为本地路径 ${raw}，但当前未配置 PUBLIC_BASE_URL 且未启用云存储临时中转，上游视频生成 API 无法访问内网地址。` +
      `请前往「设置 → 存储位置」配置云存储中转（R2/OSS/COS/S3），或在服务器 .env 配置 PUBLIC_BASE_URL。`,
    )
  }
  return raw
}

async function resolvePublicMediaUrls(refs: string[] | null | undefined, kind: 'image' | 'video' | 'audio'): Promise<string[]> {
  if (!Array.isArray(refs) || !refs.length) return []
  const items = Array.from(new Set(refs.map((item) => String(item || '').trim()).filter(Boolean)))
  const resolved = await Promise.all(items.map((item) => resolvePublicMediaUrl(item, kind)))
  return resolved.filter((item): item is string => !!item)
}

function normalizeStoredVideoResolution(resolution: string | null | undefined): string | undefined {
  const value = String(resolution || '').trim().toLowerCase()
  if (value === '480p' || value === '720p' || value === '1080p') return value
  if (value === '2k') return '2K'
  return undefined
}

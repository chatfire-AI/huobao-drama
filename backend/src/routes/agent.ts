/**
 * Agent 聊天路由 — 支持 SSE 流式推送（/stream）与非流式兼容版本（/chat）
 */
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { validAgentTypes } from '../agents/index.js'
import { buildAgentRequestContext } from '../agents/context.js'
import { loadBasePromptFile } from '../agents/prompts.js'
import { mastra } from '../mastra/index.js'
import { getConfigById, getTextConfig } from '../services/ai.js'
import { calculateFiremuxTextCost, isFiremuxBaseUrl, type FiremuxCostResult } from '../services/firemux-pricing.js'
import { success, badRequest } from '../utils/response.js'
import { logTaskError, logTaskPayload, logTaskProgress, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'

const app = new Hono()

function extractTokenCounts(usage: any): { inputTokens: number; outputTokens: number; cachedInputTokens: number } {
  if (!usage || typeof usage !== 'object') return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
  const inputTokens = Number(usage.inputTokens ?? usage.promptTokens ?? usage.input_tokens ?? usage.prompt_tokens ?? 0) || 0
  const outputTokens = Number(usage.outputTokens ?? usage.completionTokens ?? usage.output_tokens ?? usage.completion_tokens ?? 0) || 0
  const cachedInputTokens = Number(usage.cachedInputTokens ?? usage.cached_input_tokens ?? usage.cacheReadInputTokens ?? 0) || 0
  return { inputTokens, outputTokens, cachedInputTokens }
}

async function computeAgentFiremuxCost(
  agentType: string,
  modelOverride: string | undefined,
  textConfigId: number | undefined,
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number },
): Promise<FiremuxCostResult | null> {
  try {
    const textConfig = (textConfigId ? await getConfigById(textConfigId) : null) || await getTextConfig()
    if (!isFiremuxBaseUrl(textConfig.baseUrl)) return null
    const promptFile = await loadBasePromptFile(agentType)
    const modelName = modelOverride || promptFile?.model || textConfig.model
    return await calculateFiremuxTextCost({
      baseUrl: textConfig.baseUrl,
      model: modelName,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cachedInputTokens: usage.cachedInputTokens,
    })
  } catch {
    return null
  }
}

// Mastra v1.17 的 ToolCallChunk / ToolResultChunk 结构：
// { type: 'tool-call', payload: { toolCallId, toolName, args } }
// { type: 'tool-result', payload: { toolCallId, toolName, result, isError } }
function normalizeToolName(entry: any) {
  return entry?.payload?.toolName
    || entry?.toolName
    || entry?.tool?.toolName
    || entry?.tool?.id
    || entry?.name
    || entry?.type
    || null
}

function normalizeToolResult(entry: any) {
  const result = entry?.payload?.result ?? entry?.result ?? entry?.payload?.output ?? entry?.output ?? entry?.data ?? null
  return typeof result === 'string' ? result : JSON.stringify(result)
}

/** 将工具名映射为可读的阶段标识，供前端实时进度条展示 */
export function describeAgentToolStep(toolName: string | null): string {
  switch (toolName) {
    case 'read_episode_script':
    case 'rewrite_to_screenplay':
      return 'reading_script'
    case 'save_script':
      return 'saving_script'
    case 'read_script_for_extraction':
    case 'read_existing_characters':
    case 'read_existing_scenes':
    case 'read_existing_props':
      return 'reading_assets'
    case 'save_dedup_characters':
      return 'saving_characters'
    case 'save_dedup_scenes':
      return 'saving_scenes'
    case 'save_dedup_props':
      return 'saving_props'
    case 'read_storyboard_context':
      return 'reading_storyboard_context'
    case 'save_storyboards':
      return 'saving_storyboards'
    case 'update_storyboard':
      return 'updating_storyboard'
    case 'save_character_final_prompt':
    case 'save_character_styling_final_prompt':
    case 'save_scene_final_prompt':
    case 'save_prop_final_prompt':
      return 'saving_final_prompt'
    default:
      return toolName || 'working'
  }
}

// POST /agent/:type/stream — SSE 流式 Agent 对话（防反代 504 超时 + 实时反馈 Tool 进度）
app.post('/:type/stream', async (c) => {
  const agentType = c.req.param('type')
  if (!validAgentTypes.includes(agentType)) {
    return badRequest(c, `无效的 Agent 类型：${agentType}`)
  }

  const body = await c.req.json().catch(() => ({}))
  const { message, drama_id, episode_id } = body

  if (!episode_id || !drama_id) {
    return badRequest(c, '需要 drama_id 与 episode_id')
  }

  const agent = mastra.getAgent(agentType)
  if (!agent) {
    return badRequest(c, 'Agent 不存在')
  }

  const requestContext = buildAgentRequestContext({
    episodeId: episode_id,
    dramaId: drama_id,
    modelOverride: body.model || undefined,
    textConfigId: body.config_id || undefined,
  })

  logTaskStart('AgentStream', agentType, {
    dramaId: drama_id,
    episodeId: episode_id,
  })

  return streamSSE(c, async (stream) => {
    const startTime = performance.now()
    const abortController = new AbortController()
    stream.onAbort(() => {
      abortController.abort()
    })

    // 15 秒保活心跳，防止 Nginx / Cloudflare / 云负载均衡因长思考无字节输出断开 504
    const heartbeat = setInterval(() => {
      void stream.writeSSE({ event: 'ping', data: JSON.stringify({ ts: Date.now() }) }).catch(() => {})
    }, 15_000)

    const collectedCalls: { toolName: string | null; args: any }[] = []
    const collectedResults: { toolName: string | null; result: string }[] = []
    let fullText = ''
    let stepInputTokens = 0
    let stepOutputTokens = 0
    let stepCachedTokens = 0
    let finalUsage: any = null

    try {
      await stream.writeSSE({
        event: 'start',
        data: JSON.stringify({ agentType, step: 'initializing' }),
      })

      const agentStream = await agent.stream(
        [{ role: 'user', content: message }],
        {
          maxSteps: 20,
          requestContext,
          abortSignal: abortController.signal,
        } as any,
      )

      for await (const chunk of agentStream.fullStream as AsyncIterable<any>) {
        if (abortController.signal.aborted) break
        const chunkType = chunk?.type || ''

        if (chunkType === 'text-delta') {
          const delta = chunk?.payload?.text ?? chunk?.textDelta ?? ''
          if (delta) fullText += delta
        } else if (chunkType === 'tool-call') {
          const toolName = normalizeToolName(chunk)
          const args = chunk?.payload?.args ?? chunk?.args ?? null
          collectedCalls.push({ toolName, args })
          await stream.writeSSE({
            event: 'tool-call',
            data: JSON.stringify({
              toolName,
              step: describeAgentToolStep(toolName),
              shotCount: Array.isArray(args?.storyboards) ? args.storyboards.length : undefined,
            }),
          })
        } else if (chunkType === 'tool-result') {
          const toolName = normalizeToolName(chunk)
          const resultStr = normalizeToolResult(chunk)
          collectedResults.push({ toolName, result: resultStr })
          await stream.writeSSE({
            event: 'tool-result',
            data: JSON.stringify({
              toolName,
              step: describeAgentToolStep(toolName),
              refreshHint: Boolean(toolName && /^save_|^update_/.test(toolName)),
            }),
          })
        } else if (chunkType === 'step-finish') {
          const u = extractTokenCounts(chunk?.payload?.output?.usage ?? chunk?.payload?.usage ?? chunk?.usage)
          stepInputTokens += u.inputTokens
          stepOutputTokens += u.outputTokens
          stepCachedTokens += u.cachedInputTokens
        } else if (chunkType === 'finish') {
          finalUsage = chunk?.payload?.output?.usage ?? chunk?.payload?.totalUsage ?? chunk?.payload?.usage ?? chunk?.usage ?? finalUsage
        }
      }

      if (!finalUsage) {
        try {
          finalUsage = await (agentStream as any).usage
        } catch {}
      }
      const parsedFinal = extractTokenCounts(finalUsage)
      const effectiveUsage = (parsedFinal.inputTokens + parsedFinal.outputTokens) > 0
        ? parsedFinal
        : { inputTokens: stepInputTokens, outputTokens: stepOutputTokens, cachedInputTokens: stepCachedTokens }
      const cost = await computeAgentFiremuxCost(agentType, body.model || undefined, body.config_id || undefined, effectiveUsage)

      const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
      logTaskSuccess('AgentStream', agentType, {
        elapsedSeconds: elapsed,
        tools: collectedCalls.map(tc => tc.toolName),
        ...(cost ? { costUsd: cost.cost_usd, costCny: cost.cost_cny, tokens: cost.usage?.total_tokens } : {}),
      })

      await stream.writeSSE({
        event: 'done',
        data: JSON.stringify({
          type: 'done',
          text: fullText,
          toolCalls: collectedCalls,
          toolResults: collectedResults,
          elapsedSeconds: elapsed,
          ...(cost ? { cost } : {}),
        }),
      })
    } catch (err: any) {
      if (abortController.signal.aborted) return
      const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
      logTaskError('AgentStream', agentType, { elapsedSeconds: elapsed, error: err?.message })
      await stream.writeSSE({
        event: 'error',
        data: JSON.stringify({ message: err?.message || 'Agent 执行失败' }),
      })
    } finally {
      clearInterval(heartbeat)
    }
  })
})

// POST /agent/:type/chat — 非流式 Agent 对话（向下兼容）
app.post('/:type/chat', async (c) => {
  const agentType = c.req.param('type')
  if (!validAgentTypes.includes(agentType)) {
    return badRequest(c, `无效的 Agent 类型：${agentType}`)
  }

  const body = await c.req.json()
  const { message, drama_id, episode_id } = body

  logTaskStart('Agent', agentType, {
    dramaId: drama_id,
    episodeId: episode_id,
    message,
  })
  logTaskPayload('Agent', `${agentType} input`, body)

  if (!episode_id || !drama_id) {
    logTaskError('Agent', agentType, { reason: 'missing drama_id or episode_id' })
    return badRequest(c, '需要 drama_id 与 episode_id')
  }

  const agent = mastra.getAgent(agentType)
  if (!agent) {
    logTaskError('Agent', agentType, { reason: 'agent not found' })
    return badRequest(c, 'Agent 不存在')
  }

  const requestContext = buildAgentRequestContext({
    episodeId: episode_id,
    dramaId: drama_id,
    modelOverride: body.model || undefined,
    textConfigId: body.config_id || undefined,
  })

  const startTime = performance.now()

  try {
    const result = await agent.generate(
      [{ role: 'user', content: message }],
      { maxSteps: 20, requestContext },
    )

    const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
    const chatUsage = extractTokenCounts((result as any)?.totalUsage ?? (result as any)?.usage)
    const cost = await computeAgentFiremuxCost(agentType, body.model || undefined, body.config_id || undefined, chatUsage)
    logTaskSuccess('Agent', agentType, {
      elapsedSeconds: elapsed,
      ...(cost ? { costUsd: cost.cost_usd, costCny: cost.cost_cny, tokens: cost.usage?.total_tokens } : {}),
    })

    // 收集所有 tool calls 和 results
    const toolCalls = result.toolCalls || []
    const toolResults = result.toolResults || []
    const normalizedToolCalls = toolCalls.map((tc: any) => ({
      toolName: normalizeToolName(tc),
      args: tc?.payload?.args ?? tc?.args ?? tc?.input ?? null,
    }))
    const normalizedToolResults = toolResults.map((tr: any) => ({
      toolName: normalizeToolName(tr),
      result: normalizeToolResult(tr),
    }))

    logTaskProgress('Agent', 'tool-summary', {
      agentType,
      toolCalls: normalizedToolCalls.map((tc: any) => tc.toolName),
      toolResults: normalizedToolResults.map((tr: any) => tr.toolName),
    })
    logTaskPayload('Agent', `${agentType} tool-results`, normalizedToolResults)

    return success(c, {
      type: 'done',
      text: result.text || '',
      toolCalls: normalizedToolCalls,
      toolResults: normalizedToolResults,
      ...(cost ? { cost } : {}),
    })
  } catch (err: any) {
    const elapsed = ((performance.now() - startTime) / 1000).toFixed(1)
    logTaskError('Agent', agentType, { elapsedSeconds: elapsed, error: err.message })
    console.error(err.stack || err)
    return badRequest(c, err.message || 'Agent 执行失败')
  }
})

// GET /agent/:type/debug
app.get('/:type/debug', async (c) => {
  const agentType = c.req.param('type')
  if (!validAgentTypes.includes(agentType)) return badRequest(c, '无效的 Agent 类型')
  return success(c, { agent_type: agentType, valid: true })
})

export default app

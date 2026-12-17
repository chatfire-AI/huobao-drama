/**
 * 文本模型请求体补丁（thinking-off / temperature / max_tokens）
 *
 * 抽离为纯模块以便单测覆盖不同 provider、中转域名和模型系列的参数兼容策略。
 */

export interface TextFetchPatchOptions {
  providerName: string
  baseURL: string
  modelName?: string
  temperature?: number | null
  thinkingOffEnabled?: boolean
  thinkingOffPatchRaw?: string
  defaultMaxTokens?: number
  baseFetch?: typeof fetch
}

const DEFAULT_THINKING_OFF_ENABLED = (process.env.AI_DISABLE_THINKING ?? 'true').toLowerCase() !== 'false'
const DEFAULT_MAX_TOKENS = Number(process.env.AI_MAX_TOKENS || 16384)

export function isOfficialTextHost(baseURL: string): boolean {
  return /api\.openai\.com|generativelanguage\.googleapis\.com|api\.anthropic\.com/.test(baseURL)
}

export function isOfficialOpenAIHost(baseURL: string): boolean {
  return /api\.openai\.com/.test(baseURL)
}

function normalizeModelId(modelName?: string | null): string {
  const raw = String(modelName || '').trim().toLowerCase()
  const slash = raw.lastIndexOf('/')
  return slash >= 0 ? raw.slice(slash + 1) : raw
}

/**
 * 判断是否为 OpenAI 模型系列（gpt-* / o1 / o3 / o4 / chatgpt-*）。
 * 即使通过 Firemux 等透传网关调用（baseURL 非 api.openai.com），上游仍是 OpenAI API，
 * 会严格校验请求体字段并拒绝 thinking / enable_thinking 等非 OpenAI 参数。
 */
export function isOpenAIModel(modelName?: string | null): boolean {
  const id = normalizeModelId(modelName)
  return /^(?:gpt-|o[134](?:$|[-.])|chatgpt-)/.test(id)
}

/**
 * 判断是否为 OpenAI 推理模型（o1 / o3 / o4 / gpt-5+ 非 chat 变体）。
 * 这类模型在 `/v1/chat/completions` 上不支持带推理的工具调用（部分模型且不支持 reasoning_effort='none'），
 * 同时拒绝 `temperature` / `top_p` / `max_tokens`。
 */
export function isOpenAIReasoningModel(modelName?: string | null): boolean {
  const id = normalizeModelId(modelName)
  if (/^o[134](?:$|[-.])/.test(id)) return true
  if (/^gpt-(?:[5-9]|\d{2,})(?:$|[-.])/.test(id) && !/^gpt-(?:[5-9]|\d{2,})(?:\.\d+)?-chat(?:$|-)/.test(id)) return true
  return false
}

/**
 * 判断是否应对该 OpenAI 模型启用 Responses API (`/v1/responses`)。
 *
 * OpenAI 推理模型（o1 / o3 / o4 / gpt-5+ / gpt-6+ 非 chat 变体）在 `/v1/chat/completions`
 * 上开启 Function Tools 会被上游 400 拒绝（"Function tools with reasoning_effort are not supported ...
 * use /v1/responses"），且 gpt-6.3-astra / gpt-6.1-sol / gpt-6-astra 等模型不支持 `reasoning_effort: 'none'`。
 * 切换到官方 `/v1/responses` 可原生支持多轮工具调用与加密推理状态回传，同时不影响
 * DeepSeek / Qwen / Kimi / GLM / GPT-4o / gpt-5-chat-latest 等继续走 `/v1/chat/completions`。
 */
export function shouldUseOpenAIResponsesAPI(providerName: string, modelName?: string | null): boolean {
  return String(providerName || '').trim().toLowerCase() === 'openai' && isOpenAIReasoningModel(modelName)
}

/**
 * 为 `@ai-sdk/openai` 的 Responses 模型注入推理/无状态默认选项：
 * - `forceReasoning: true`：弥补当前 `@ai-sdk/openai` 未内置识别 `gpt-6*` 的缺口，
 *   确保系统消息使用 `developer` 角色、自动剔除 `temperature`/`top_p` 并请求 `reasoning.encrypted_content`。
 * - `store: false`：避免多轮工具调用在第二轮发出依赖服务端存储的 `item_reference`，
 *   改为无状态回传完整推理项与函数调用项，保障经由多渠道负载均衡中转网关时稳定执行。
 */
export function withOpenAIResponsesDefaults<T extends object>(model: T): T {
  return new Proxy(model, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target)
      if ((prop === 'doGenerate' || prop === 'doStream') && typeof value === 'function') {
        return (options: any) => {
          const existingProviderOptions =
            options?.providerOptions && typeof options.providerOptions === 'object'
              ? options.providerOptions
              : {}
          const existingOpenAIOptions =
            existingProviderOptions.openai && typeof existingProviderOptions.openai === 'object'
              ? existingProviderOptions.openai
              : {}
          return value.call(target, {
            ...(options || {}),
            providerOptions: {
              ...existingProviderOptions,
              openai: {
                forceReasoning: true,
                store: false,
                ...existingOpenAIOptions,
              },
            },
          })
        }
      }
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

export function openaiThinkingOffPatch(rawOverride?: string): Record<string, any> {
  const fallback = {
    thinking: { type: 'disabled' },   // new-api 通用 / DeepSeek / Volcengine / GLM
    enable_thinking: false,           // Qwen / 阿里系
    reasoning_effort: 'none',         // OpenAI 风格枚举（Gemini 渠道映射为 budget 0）
  }
  const raw = rawOverride !== undefined ? rawOverride : process.env.AI_THINKING_OFF_PATCH
  if (!raw) return fallback
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

/**
 * 关闭思考(thinking)模式
 *
 * 背景：new-api 类中转站对 thinking 模型强制要求多轮请求回传 reasoning_content，
 * 而 Agent 多轮工具调用无法回传，会被中转站 400 拒绝
 * ("The `reasoning_content` in the thinking mode must be passed back to the API")。
 * 这里在请求体注入各厂商风格的关思考参数，让模型不产出 reasoning_content。
 *
 * - 默认开启；AI_DISABLE_THINKING=false 可关闭注入
 * - 官方 OpenAI / Gemini / Anthropic 端点，以及走中转网关的 OpenAI 模型（gpt-* / o1 / o3 / o4）跳过
 *   （OpenAI 上游严格校验参数，会以 400 Unknown parameter 拒绝 thinking / enable_thinking）
 * - AI_THINKING_OFF_PATCH 可传 JSON 覆盖注入的 OpenAI 风格参数（适配不同中转站）
 */
export function createThinkingOffFetch(
  providerName: string,
  baseURL: string,
  modelName?: string,
  options?: {
    thinkingOffEnabled?: boolean
    thinkingOffPatchRaw?: string
    baseFetch?: typeof fetch
  },
): typeof fetch | undefined {
  const enabled = options?.thinkingOffEnabled ?? DEFAULT_THINKING_OFF_ENABLED
  if (!enabled || isOfficialTextHost(baseURL)) return undefined
  // Anthropic /v1/messages 默认关闭扩展思考，且不接受 OpenAI 风格字段
  if (providerName === 'anthropic') return undefined
  // OpenAI 模型即便经由中转网关透传，上游仍为 OpenAI 官方协议，不注入非标准思考字段
  if (providerName !== 'gemini' && isOpenAIModel(modelName)) return undefined

  const openaiPatch = openaiThinkingOffPatch(options?.thinkingOffPatchRaw)
  const base = options?.baseFetch || fetch

  return async (input: any, init?: any) => {
    try {
      if (init?.body && typeof init.body === 'string') {
        const body = JSON.parse(init.body)
        if (providerName === 'gemini' && Array.isArray(body?.contents)) {
          // Gemini 原生格式。Gemini 3/4+ 系列思考参数改名 thinkingLevel(low/high)，
          // 旧参数 thinkingBudget 会被 400 拒绝("requires thinkingLevel, not thinkingBudget")；
          // 2.x 及更早仍用 thinkingBudget: 0。模型名从 URL(/models/<model>:)或 body 嗅探
          const url = String(typeof input === 'string' ? input : input?.url || '')
          const isGemini3Plus = /gemini-(?:[3-9]|\d{2})/i.test(url) || /gemini-(?:[3-9]|\d{2})/i.test(String(body?.model || ''))
          body.generationConfig = {
            ...(body.generationConfig || {}),
            thinkingConfig: isGemini3Plus
              ? { thinkingLevel: 'low' }
              : { thinkingBudget: 0, includeThoughts: false },
          }
          init = { ...init, body: JSON.stringify(body) }
        } else if (Array.isArray(body?.messages)) {
          // 运行时再校验一次 body.model，防止 modelOverride / 路由别名落到 OpenAI 模型
          if (!isOpenAIModel(body?.model || modelName)) {
            Object.assign(body, openaiPatch)
            init = { ...init, body: JSON.stringify(body) }
          }
        }
      }
    } catch { /* 解析失败则原样透传 */ }
    return base(input, init)
  }
}

/**
 * 在请求体中写入配置的温度
 *
 * 背景：部分模型服务端强制固定温度（如 kimi-k2 系只允许 0.6，
 * 报 "invalid temperature: only 0.6 is allowed for this model"），
 * 需要在文本服务配置里显式指定并随每个请求下发。
 * inner 传 thinking-off fetch 时可链式叠加两个补丁。
 */
export function createTemperatureFetch(
  providerName: string,
  temperature: number,
  inner?: typeof fetch,
  modelName?: string,
): typeof fetch {
  const base = inner || fetch
  return async (input: any, init?: any) => {
    try {
      if (init?.body && typeof init.body === 'string') {
        const body = JSON.parse(init.body)
        if (providerName === 'gemini' && Array.isArray(body?.contents)) {
          // Gemini 原生格式
          body.generationConfig = { ...(body.generationConfig || {}), temperature }
          init = { ...init, body: JSON.stringify(body) }
        } else if (Array.isArray(body?.messages)) {
          // OpenAI 兼容格式；OpenAI 推理模型拒绝 temperature，不予注入
          if (!isOpenAIReasoningModel(body?.model || modelName)) {
            body.temperature = temperature
            init = { ...init, body: JSON.stringify(body) }
          }
        }
      }
    } catch { /* 解析失败则原样透传 */ }
    return base(input, init)
  }
}

/**
 * 在请求体中注入输出上限与 OpenAI 推理模型参数兼容兜底
 *
 * 背景：Agent 输出可能包含大段规划文本 + 工具调用（尤其分批保存时），
 * 而服务商默认 max_tokens 很小（如 DeepSeek 默认 4096/8192），
 * 模型写作到一半被截断、工具调用从未生成，表现为「Agent 正常结束但什么都没保存」。
 * 这里显式抬高输出上限，给足模型完整生成工具调用的空间。
 * AI_MAX_TOKENS 可覆盖默认值（如某些中转站限制更严）。
 *
 * OpenAI 端点与 OpenAI 模型（含经由中转网关调用的 o 系 / gpt-5+ / gpt-6+）不注入 max_tokens：
 * - 推理模型拒绝 `temperature` / `top_p`（Mastra 默认下发 `temperature: 0`）与 `max_tokens`：
 *   在 Chat Completions 与 Responses API 请求体上均做兜底剥离/迁移（`max_completion_tokens` 或 `max_output_tokens`）。
 * - 对 Responses API 请求兜底 `store: false` 与 `include: ['reasoning.encrypted_content']`，
 *   避免多步工具调用在多渠道中转网关上因 `item_reference` 失效。
 */
export function createMaxTokensFetch(
  providerName: string,
  baseURL: string,
  modelName?: string,
  inner?: typeof fetch,
  maxTokens: number = DEFAULT_MAX_TOKENS,
): typeof fetch {
  const base = inner || fetch
  return async (input: any, init?: any) => {
    try {
      if (init?.body && typeof init.body === 'string') {
        const body = JSON.parse(init.body)
        if (providerName === 'gemini' && Array.isArray(body?.contents)) {
          // Gemini 原生格式
          body.generationConfig = { ...(body.generationConfig || {}), maxOutputTokens: maxTokens }
          init = { ...init, body: JSON.stringify(body) }
        } else if (Array.isArray(body?.messages) || body?.input !== undefined) {
          const targetModel = body?.model || modelName
          const isResponses = body?.input !== undefined && !Array.isArray(body?.messages)
          if (isOpenAIReasoningModel(targetModel)) {
            let modified = false
            const reasoningDisabled = body?.reasoning_effort === 'none' || body?.reasoning?.effort === 'none'
            if (!reasoningDisabled) {
              if ('temperature' in body) {
                delete body.temperature
                modified = true
              }
              if ('top_p' in body) {
                delete body.top_p
                modified = true
              }
            }
            if (body.max_tokens !== undefined) {
              const targetField = isResponses ? 'max_output_tokens' : 'max_completion_tokens'
              if (body[targetField] === undefined) {
                body[targetField] = body.max_tokens
              }
              delete body.max_tokens
              modified = true
            }
            if (isResponses) {
              if (body.store === undefined) {
                body.store = false
                modified = true
              }
              if (body.store === false) {
                const includeList = Array.isArray(body.include) ? [...body.include] : []
                if (!includeList.includes('reasoning.encrypted_content')) {
                  includeList.push('reasoning.encrypted_content')
                  body.include = includeList
                  modified = true
                }
              }
            }
            if (modified) {
              init = { ...init, body: JSON.stringify(body) }
            }
          } else if (Array.isArray(body?.messages) && !isOfficialOpenAIHost(baseURL) && !isOpenAIModel(targetModel)) {
            // 非 OpenAI 兼容模型（DeepSeek / Qwen / Kimi / GLM / Volcengine 等）抬高默认输出上限
            body.max_tokens = maxTokens
            init = { ...init, body: JSON.stringify(body) }
          }
        }
      }
    } catch { /* 解析失败则原样透传 */ }
    return base(input, init)
  }
}

/** 组合文本请求的 fetch 补丁链：thinking-off + temperature + max_tokens/reasoning 兼容 */
export function buildTextModelFetch(options: TextFetchPatchOptions): typeof fetch | undefined {
  const {
    providerName,
    baseURL,
    modelName,
    temperature = null,
    thinkingOffEnabled,
    thinkingOffPatchRaw,
    defaultMaxTokens,
    baseFetch,
  } = options

  const thinkingOffFetch = createThinkingOffFetch(providerName, baseURL, modelName, {
    thinkingOffEnabled,
    thinkingOffPatchRaw,
    baseFetch,
  })
  const baseAfterThinking = thinkingOffFetch || baseFetch
  const tempFetch = temperature !== null && temperature !== undefined
    ? createTemperatureFetch(providerName, temperature, baseAfterThinking, modelName)
    : baseAfterThinking

  if (providerName === 'anthropic') {
    return tempFetch
  }
  if (isOfficialOpenAIHost(baseURL) && !isOpenAIReasoningModel(modelName)) {
    return tempFetch
  }

  return createMaxTokensFetch(providerName, baseURL, modelName, tempFetch, defaultMaxTokens)
}

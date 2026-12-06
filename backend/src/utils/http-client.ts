/**
 * 全局 HTTP 连接层（基于 Node.js 内置 fetch 底层 undici Dispatcher）与建连安全重试工具。
 *
 * 解决国内用户桌面端高频 `fetch failed`（精准 10s 中断）与慢图超时问题：
 * 1. 将 undici 默认 10s connectTimeout 提升至 30s，避免跨境/晚高峰 TLS 握手抖动直接失败；
 * 2. 将 headersTimeout / bodyTimeout 提升至 600s，匹配高画质生图/长推理请求；
 * 3. 缩短空闲 keep-alive 时长，降低复用 Nginx 半关闭连接触发 UND_ERR_SOCKET 的概率；
 * 4. 检测到 HTTP_PROXY / HTTPS_PROXY 环境变量时自动启用 EnvHttpProxyAgent；
 * 5. 提供严格的「发包前建连错误」判定与 Firemux .com <-> .cn 自动节点容灾切换。
 */
import { Agent, EnvHttpProxyAgent, setGlobalDispatcher, type Dispatcher } from 'undici'

const DEFAULT_CONNECT_TIMEOUT_MS = 30_000
const DEFAULT_HEADERS_TIMEOUT_MS = 600_000
const DEFAULT_BODY_TIMEOUT_MS = 600_000
const DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 4_000
const DEFAULT_KEEP_ALIVE_MAX_TIMEOUT_MS = 15_000

/**
 * 100% 发生在 HTTP 请求体发往服务端之前的建连/解析错误码。
 * 仅此类错误允许自动重试或切换 Firemux 节点，杜绝对已送达服务端的生图/视频请求重复扣费。
 */
const PRE_REQUEST_CONNECT_ERROR_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETDOWN',
  'ETIMEDOUT',
])

const PRE_REQUEST_CONNECT_ERROR_NAMES = new Set([
  'ConnectTimeoutError',
])

let configured = false

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1000 ? Math.floor(n) : fallback
}

export interface GlobalHttpConfigResult {
  proxyEnabled: boolean
  connectTimeoutMs: number
  headersTimeoutMs: number
  bodyTimeoutMs: number
}

/**
 * 配置 Node 全局 fetch（undici）Dispatcher。幂等，默认进程启动时调用一次。
 */
export function configureGlobalHttpDispatcher(
  env: NodeJS.ProcessEnv = process.env,
  force = false,
): GlobalHttpConfigResult {
  const connectTimeoutMs = parsePositiveInt(env.HUOBAO_CONNECT_TIMEOUT_MS, DEFAULT_CONNECT_TIMEOUT_MS)
  const headersTimeoutMs = parsePositiveInt(env.HUOBAO_HEADERS_TIMEOUT_MS, DEFAULT_HEADERS_TIMEOUT_MS)
  const bodyTimeoutMs = parsePositiveInt(env.HUOBAO_BODY_TIMEOUT_MS, DEFAULT_BODY_TIMEOUT_MS)
  const httpProxy = (env.HTTP_PROXY || env.http_proxy || '').trim()
  const httpsProxy = (env.HTTPS_PROXY || env.https_proxy || '').trim()
  const noProxy = (env.NO_PROXY || env.no_proxy || '').trim()
  const proxyEnabled = Boolean(httpProxy || httpsProxy)

  if (configured && !force) {
    return { proxyEnabled, connectTimeoutMs, headersTimeoutMs, bodyTimeoutMs }
  }

  const commonOptions = {
    connect: {
      timeout: connectTimeoutMs,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 500,
    },
    headersTimeout: headersTimeoutMs,
    bodyTimeout: bodyTimeoutMs,
    keepAliveTimeout: DEFAULT_KEEP_ALIVE_TIMEOUT_MS,
    keepAliveMaxTimeout: DEFAULT_KEEP_ALIVE_MAX_TIMEOUT_MS,
  }

  const dispatcher: Dispatcher = proxyEnabled
    ? new EnvHttpProxyAgent({
        ...commonOptions,
        ...(httpProxy ? { httpProxy } : {}),
        ...(httpsProxy ? { httpsProxy } : {}),
        ...(noProxy ? { noProxy } : {}),
      })
    : new Agent(commonOptions)

  setGlobalDispatcher(dispatcher)
  configured = true
  return { proxyEnabled, connectTimeoutMs, headersTimeoutMs, bodyTimeoutMs }
}

/**
 * 沿 error -> cause（及 AggregateError.errors）提取所有底层错误码/错误名。
 */
export function extractNetworkErrorCodes(error: unknown): string[] {
  const codes: string[] = []
  const visited = new Set<unknown>()

  const walk = (err: unknown, depth: number) => {
    if (!err || typeof err !== 'object' || depth > 4 || visited.has(err)) return
    visited.add(err)
    const obj = err as { code?: unknown; name?: unknown; cause?: unknown; errors?: unknown }
    if (typeof obj.code === 'string' && obj.code.trim()) {
      codes.push(obj.code.trim())
    }
    if (typeof obj.name === 'string' && obj.name.trim() && obj.name !== 'Error' && obj.name !== 'TypeError') {
      codes.push(obj.name.trim())
    }
    if (Array.isArray(obj.errors)) {
      for (const sub of obj.errors) walk(sub, depth + 1)
    }
    if (obj.cause) {
      walk(obj.cause, depth + 1)
    }
  }

  walk(error, 0)
  return codes
}

/**
 * 判断异常是否属于「明确发生在 HTTP 发包之前的建连/DNS 失败」。
 * 仅对这类错误执行自动重试或 Firemux 节点容灾，避免重复计费。
 */
export function isPreRequestConnectError(error: unknown): boolean {
  const codes = extractNetworkErrorCodes(error)
  if (codes.length === 0) return false
  // 排除任何明确超时/中止（如 AbortSignal.timeout / HeadersTimeoutError / BodyTimeoutError）
  if (codes.some(c => c === 'AbortError' || c === 'TimeoutError' || c === 'UND_ERR_HEADERS_TIMEOUT' || c === 'UND_ERR_BODY_TIMEOUT')) {
    return false
  }
  return codes.some(c => PRE_REQUEST_CONNECT_ERROR_CODES.has(c) || PRE_REQUEST_CONNECT_ERROR_NAMES.has(c))
}

/**
 * Firemux 节点容灾切换：
 * - 国际/旧域名（api.firemux.com / api.firemux.site / api.chatfire.site）建连失败 → 切国内广州节点 api.firemux.cn
 * - 国内节点（api.firemux.cn）建连失败 → 切国际香港节点 api.firemux.com
 * - 非 Firemux 地址返回 null（仅原地址重试）
 */
export function swapFiremuxOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    if (host === 'api.firemux.com' || host === 'api.firemux.site' || host === 'api.chatfire.site') {
      parsed.hostname = 'api.firemux.cn'
      return parsed.toString()
    }
    if (host === 'api.firemux.cn') {
      parsed.hostname = 'api.firemux.com'
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}

export interface ConnectRetryOptions {
  /** 最大建连重试次数（不含首次），默认 2（共最多尝试 3 次） */
  maxRetries?: number
  /** 每次重试等待毫秒数组，默认 [800, 2500] */
  backoffMs?: number[]
  /** 是否在 Firemux 节点间自动容灾切换（.com <-> .cn），默认 true */
  allowFiremuxFailover?: boolean
  /** 可注入 fetch 实现（供单测使用） */
  fetchImpl?: typeof fetch
  /** 重试日志回调 */
  onRetry?: (info: { attempt: number; delayMs: number; codes: string[]; failover: boolean; nextUrl: string }) => void
}

/**
 * 发起单次 HTTP 请求，仅在「发包前建连失败」时执行退避重试及 Firemux 节点自动容灾。
 */
export async function fetchWithConnectRetry(
  url: string,
  init: RequestInit,
  options: ConnectRetryOptions = {},
): Promise<Response> {
  const maxRetries = options.maxRetries ?? 2
  const backoffMs = options.backoffMs ?? [800, 2500]
  const allowFailover = options.allowFiremuxFailover ?? true
  const doFetch = options.fetchImpl ?? fetch

  let currentUrl = url
  let swapped = false

  for (let attempt = 0; ; attempt++) {
    try {
      return await doFetch(currentUrl, init)
    } catch (err) {
      if (attempt >= maxRetries || !isPreRequestConnectError(err)) {
        throw err
      }
      let failover = false
      if (allowFailover && !swapped) {
        const alternate = swapFiremuxOrigin(currentUrl)
        if (alternate) {
          currentUrl = alternate
          swapped = true
          failover = true
        }
      }
      const delayMs = backoffMs[attempt] ?? backoffMs[backoffMs.length - 1] ?? 2000
      options.onRetry?.({
        attempt: attempt + 1,
        delayMs,
        codes: extractNetworkErrorCodes(err),
        failover,
        nextUrl: currentUrl,
      })
      if (delayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, delayMs))
      }
    }
  }
}

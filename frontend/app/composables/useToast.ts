/**
 * 统一错误提示入口 — 把裸技术错误（Failed to fetch / API error 500: {...} /
 * 上游错误码 / ffmpeg 输出 / SDK 英文原文）解析为「用户可读摘要 + 脱敏详细原因 + 排查建议」。
 *
 * - parseErrorDetail(err, { fallback? }): 返回 { summary, detail, code, hint }，供任务抽屉与失败卡片完整展示
 * - mapError(err, { fallback? }): 返回友好摘要文案（内联展示与 toast 复用）
 * - toastError(err, { fallback?, duration? }): toast.error(mapError(...))，错误统一 5s
 */
import { toast } from 'vue-sonner'
import { i18n } from '~/composables/i18n'

const t = (key: string, params?: Record<string, unknown>) => i18n.global.t(key, params)
const isZhLocale = () => String(i18n.global.locale?.value || 'zh').startsWith('zh')

/** 内容审核特征（全站复用） */
export const MODERATION_RE = /sensitive|moderation|真人|人脸|real[\s_-]?person|审核|内容.*(违规|不合规|未通过)|content[\s_-]?policy|risk[\s_-]?control|violation|blocked/i

const NETWORK_RE = /failed to fetch|network ?error|load failed|network request failed|fetch failed/i
const NONJSON_RE = /unexpected token|not valid json|failed to parse/i
const SERVER5XX_RE = /(^|\D)5\d{2}(\D|$)|internal server error|服务器内部错误/i
const AUTH_RE = /(^|\D)40[13](\D|$)|unauthorized|forbidden|invalid[\s_-]?api[\s_-]?key|authentication|鉴权/i
const RATELIMIT_RE = /(^|\D)429(\D|$)|rate[\s_-]?limit|too many requests|quota|额度不足|insufficient/i
const TIMEOUT_RE = /timeout|timed out|polling exceeded|超时/i
const MEDIA_UNREACHABLE_RE = /media url unreachable|url unreachable|failed to download.*(image|media|audio|video)|cannot (access|fetch|download).*(url|media|image)/i
const PARAM_ERROR_RE = /invalid_request_error|invalid[_\s-]?param|bad request|must be|必须是|不合法|无效参数|参数错误/i

/** 技术特征：出现即判定不可直接原样当作短中文透传 */
const TECHY_RE = /[{}\[\]<>]|https?:\/\/|\b(error|errno|exception|code|stack|undefined|null)\b|[a-z]+_[a-z]+/i
const CJK_RE = /[一-鿿]/

export interface ParsedErrorInfo {
  summary: string
  detail: string
  code: string
  hint: string
}

function messageOf(err: unknown): string {
  if (err == null) return ''
  if (typeof err === 'string') return err
  if (err instanceof Error) return err.message || String(err)
  const anyErr = err as { message?: unknown; error_msg?: unknown; errorMsg?: unknown }
  return String(anyErr.message ?? anyErr.error_msg ?? anyErr.errorMsg ?? err)
}

/** 前端兜底脱敏：防止将密钥/签名链接直接暴露到页面或剪贴板 */
export function redactErrorText(raw: string): string {
  return String(raw || '')
    .replace(/https?:\/\/[^\s"'<>]+/gi, '[URL]')
    .replace(/(Bearer\s+)\S+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|signature|token|secret|sig)\s*["']?\s*[:=]\s*["']?)[^\s,"'}&]+/gi, '$1[redacted]')
    .replace(/\bsk-[\w-]+/g, '[redacted]')
    .trim()
}

/** 尝试从 `API error 400: {"error":{"message":"...","type":"...","code":"..."}}` 或 `[2013] ...` 提取结构化字段 */
function extractUpstreamParts(msg: string): {
  httpStatus: string
  code: string
  type: string
  extractedMessage: string
} {
  let httpStatus = ''
  let code = ''
  let type = ''
  let extractedMessage = ''

  const httpMatch = msg.match(/\bAPI error (\d{3})\s*:\s*([\s\S]*)$/i)
  const bodyCandidate = httpMatch ? (httpMatch[2] || '').trim() : msg
  if (httpMatch) httpStatus = httpMatch[1]

  const bracketCode = msg.match(/^\[([A-Za-z0-9_.-]+)\]\s*([\s\S]+)$/)
  if (bracketCode) {
    code = bracketCode[1]
    extractedMessage = bracketCode[2].trim()
  }

  // 解析嵌套 JSON 错误体
  const jsonStart = bodyCandidate.indexOf('{')
  const jsonEnd = bodyCandidate.lastIndexOf('}')
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(bodyCandidate.slice(jsonStart, jsonEnd + 1))
      const errObj = parsed?.error && typeof parsed.error === 'object' ? parsed.error : parsed
      const innerMsg = errObj?.message || errObj?.msg || errObj?.detail || parsed?.message
      const innerCode = errObj?.code ?? parsed?.code
      const innerType = errObj?.type ?? parsed?.type
      if (typeof innerMsg === 'string' && innerMsg.trim()) extractedMessage = innerMsg.trim()
      if (innerCode != null && String(innerCode).trim()) code = String(innerCode).trim()
      if (typeof innerType === 'string' && innerType.trim()) type = innerType.trim()
    } catch { /* 非合法 JSON 时保留原文 */ }
  }

  return { httpStatus, code, type, extractedMessage }
}

/**
 * 解析错误为结构化信息：友好摘要 + 脱敏详细原因 + 错误码 + 排查建议
 */
export function parseErrorDetail(err: unknown, opts?: { fallback?: string }): ParsedErrorInfo {
  const raw = redactErrorText(messageOf(err))
  if (!raw) {
    return {
      summary: opts?.fallback ? t(opts.fallback) : t('errors.unknown'),
      detail: '',
      code: '',
      hint: '',
    }
  }

  const zh = isZhLocale()
  const { httpStatus, code, type, extractedMessage } = extractUpstreamParts(raw)
  const displayCode = code || (httpStatus ? `HTTP ${httpStatus}` : '') || type
  const detailText = extractedMessage && httpStatus
    ? `HTTP ${httpStatus}${type ? ` (${type})` : ''}: ${extractedMessage}`
    : raw

  if (NETWORK_RE.test(raw)) {
    return {
      summary: t('errors.network'),
      detail: raw,
      code: displayCode,
      hint: zh ? '请检查网络连接或确认后端服务正常运行。' : 'Check network connectivity and backend server status.',
    }
  }
  if (err instanceof SyntaxError || NONJSON_RE.test(raw)) {
    return {
      summary: t('errors.server'),
      detail: raw,
      code: displayCode,
      hint: zh ? '上游网关返回了非标准响应，建议稍后重试或检查 Base URL 配置。' : 'Upstream returned invalid JSON. Retry or verify Base URL.',
    }
  }
  if (MODERATION_RE.test(raw)) {
    return {
      summary: t('errors.moderation'),
      detail: detailText,
      code: displayCode,
      hint: t('episode.vid.moderationHint'),
    }
  }
  if (MEDIA_UNREACHABLE_RE.test(raw)) {
    const targetMatch = raw.match(/(content\[\d+\]\.[a-z_]+|reference_[a-z_]+|image_url|audio_url|video_url)/i)
    const fieldNote = targetMatch ? `（${targetMatch[1]}）` : ''
    return {
      summary: zh
        ? `参考素材链接不可达${fieldNote}，上游无法拉取参考图/媒体`
        : `Reference media URL unreachable${fieldNote}`,
      detail: detailText,
      code: displayCode,
      hint: zh
        ? '上游模型拉取参考素材超时或被拦截。建议重试、减少参考图数量，或在「设置 → 存储位置」配置稳定图床/云存储中转。'
        : 'Upstream model failed to fetch reference media. Retry, reduce references, or configure S3 media relay in Settings.',
    }
  }
  if (AUTH_RE.test(raw)) {
    return {
      summary: t('errors.auth'),
      detail: detailText,
      code: displayCode,
      hint: zh ? '请前往「设置 → AI 服务」核对 API Key 与渠道权限。' : 'Verify API Key and provider permissions in Settings.',
    }
  }
  if (RATELIMIT_RE.test(raw)) {
    return {
      summary: t('errors.rateLimit'),
      detail: detailText,
      code: displayCode,
      hint: zh ? '当前通道触发限流或余额不足，请稍后重试、降低并发数或检查账户额度。' : 'Rate limited or insufficient balance. Retry later or check quota.',
    }
  }
  if (SERVER5XX_RE.test(raw)) {
    return {
      summary: t('errors.unavailable'),
      detail: detailText,
      code: displayCode,
      hint: zh ? '上游服务端临时故障，请稍后重试。' : 'Upstream server error. Please retry later.',
    }
  }
  if (TIMEOUT_RE.test(raw)) {
    return {
      summary: t('errors.timeout'),
      detail: detailText,
      code: displayCode,
      hint: zh ? '生成耗时超出预期，可先尝试「恢复原任务」避免重复扣费。' : 'Generation timed out. Try recovering the task before creating a new one.',
    }
  }

  // 上游明确返回参数/业务错误（如 API error 400: {"error":{"message":"n 必须是正整数"}}）
  if (httpStatus === '400' || httpStatus === '422' || PARAM_ERROR_RE.test(raw)) {
    const cleanReason = extractedMessage || raw
    const prefix = zh
      ? `请求参数错误${httpStatus ? `（${httpStatus}）` : ''}：`
      : `Invalid request${httpStatus ? ` (${httpStatus})` : ''}: `
    return {
      summary: `${prefix}${cleanReason.slice(0, 96)}${cleanReason.length > 96 ? '…' : ''}`,
      detail: detailText,
      code: displayCode,
      hint: zh
        ? '当前模型或中转站拒绝了请求参数（常见于参考图编辑接口或尺寸/数量限制），可尝试切换模型或调整参数。'
        : 'The provider rejected request parameters. Check model compatibility or adjust generation parameters.',
    }
  }

  // 后端友好中文（短、含中文、无技术特征）直接透传
  if (raw.length <= 60 && CJK_RE.test(raw) && !TECHY_RE.test(raw)) {
    return { summary: raw, detail: '', code: displayCode, hint: '' }
  }

  if (/^\d{3}$/.test(raw)) {
    return { summary: t('errors.requestFailed', { status: raw }), detail: raw, code: `HTTP ${raw}`, hint: '' }
  }

  // 其他未归类的具体上游错误：优先展示提取出的消息，避免吞成无意义的「操作失败」
  if (extractedMessage) {
    const shortMsg = extractedMessage.length > 100 ? `${extractedMessage.slice(0, 100)}…` : extractedMessage
    return {
      summary: zh ? `上游返回错误：${shortMsg}` : `Provider error: ${shortMsg}`,
      detail: detailText,
      code: displayCode,
      hint: '',
    }
  }

  return {
    summary: opts?.fallback ? t(opts.fallback) : t('errors.unknown'),
    detail: raw,
    code: displayCode,
    hint: '',
  }
}

/**
 * 错误 → 友好摘要文案（供 toast 及紧凑单行提示复用）
 */
export function mapError(err: unknown, opts?: { fallback?: string }): string {
  return parseErrorDetail(err, opts).summary
}

/** 统一错误 toast（默认 5s，比成功提示长） */
export function toastError(err: unknown, opts?: { fallback?: string; duration?: number }): void {
  toast.error(mapError(err, opts), { duration: opts?.duration ?? 5000 })
}

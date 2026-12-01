import crypto from 'node:crypto'
import type { Context, Next } from 'hono'
import { getCookie } from 'hono/cookie'

export const SESSION_COOKIE_NAME = 'huobao_session'

// 进程内随机派生密钥，结合访问口令用于签发 Session 与静态媒体临时 URL
const INSTANCE_SECRET = crypto.randomBytes(32).toString('hex')

export function getConfiguredAccessToken(): string | null {
  if (process.env.HUOBAO_DESKTOP === '1') return null
  const token = (process.env.HUOBAO_ACCESS_TOKEN || '').trim()
  return token || null
}

export function isAuthRequired(): boolean {
  return getConfiguredAccessToken() !== null
}

function hmacHex(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex')
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

export function verifyAccessToken(candidate: string): boolean {
  const expected = getConfiguredAccessToken()
  if (!expected) return true
  return safeEqualString(candidate.trim(), expected)
}

export function createSessionValue(): string {
  const token = getConfiguredAccessToken() || ''
  return hmacHex(`${INSTANCE_SECRET}:${token}`, 'huobao-authenticated-session-v1')
}

export function isRequestAuthenticated(c: Context): boolean {
  if (!isAuthRequired()) return true

  const authHeader = c.req.header('Authorization') || ''
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim()
    if (verifyAccessToken(bearer)) return true
  }

  const cookieVal = getCookie(c, SESSION_COOKIE_NAME)
  if (cookieVal && safeEqualString(cookieVal, createSessionValue())) {
    return true
  }

  return false
}

/**
 * 为公网参考媒体 URL 附加临时 HMAC 签名（开启鉴权时供上游视频生成模型免 Cookie 拉取本地素材）
 */
export function signStaticMediaPath(pathname: string, ttlSeconds = 7200): { exp: number; sig: string } {
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds
  const secret = `${INSTANCE_SECRET}:${getConfiguredAccessToken() || ''}`
  const sig = hmacHex(secret, `static:${normalized}:${exp}`)
  return { exp, sig }
}

export function signPublicStaticUrl(fullUrl: string, ttlSeconds = 7200): string {
  if (!isAuthRequired()) return fullUrl
  try {
    const u = new URL(fullUrl)
    if (!u.pathname.includes('/static/')) return fullUrl
    const { exp, sig } = signStaticMediaPath(u.pathname, ttlSeconds)
    u.searchParams.set('exp', String(exp))
    u.searchParams.set('sig', sig)
    return u.toString()
  } catch {
    return fullUrl
  }
}

export function verifyStaticMediaSignature(pathname: string, expRaw?: string, sigRaw?: string): boolean {
  if (!expRaw || !sigRaw) return false
  const exp = Number(expRaw)
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`
  const secret = `${INSTANCE_SECRET}:${getConfiguredAccessToken() || ''}`
  const expected = hmacHex(secret, `static:${normalized}:${exp}`)
  return safeEqualString(sigRaw, expected)
}

/** API 鉴权中间件（放行 /health 与 /auth/*） */
export async function apiAuthMiddleware(c: Context, next: Next) {
  if (!isAuthRequired()) return next()
  const path = c.req.path
  if (path === '/api/v1/health' || path.startsWith('/api/v1/auth/')) {
    return next()
  }
  if (isRequestAuthenticated(c)) return next()
  return c.json({ code: 401, message: '未授权访问，请先输入访问口令解锁' }, 401)
}

/** 静态媒体鉴权中间件（支持已登录 Cookie/Bearer 或上游模型临时签名） */
export async function staticAuthMiddleware(c: Context, next: Next) {
  if (!isAuthRequired()) return next()
  if (isRequestAuthenticated(c)) return next()
  const exp = c.req.query('exp')
  const sig = c.req.query('sig')
  if (verifyStaticMediaSignature(c.req.path, exp, sig)) return next()
  return c.json({ code: 401, message: '媒体资源受保护，未授权访问' }, 401)
}

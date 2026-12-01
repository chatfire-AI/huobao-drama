import dns from 'node:dns/promises'
import net from 'node:net'

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SsrfBlockedError'
  }
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let num = 0
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null
    const val = Number(p)
    if (val < 0 || val > 255) return null
    num = ((num << 8) | val) >>> 0
  }
  return num
}

function inCidrV4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const baseInt = ipv4ToInt(baseIp)
  if (baseInt === null) return false
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0
  return (ipInt & mask) >>> 0 === (baseInt & mask) >>> 0
}

/** 云厂商实例元数据与未指定地址（任何环境下均禁止作为 AI 探测目标） */
function isAlwaysBlockedIp(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^::ffff:/, '')
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip)
    if (n === null) return true
    // 0.0.0.0/8 (本网络) & 169.254.0.0/16 (AWS/阿里云/腾讯云等元数据链路本地段)
    return inCidrV4(n, '0.0.0.0', 8) || inCidrV4(n, '169.254.0.0', 16)
  }
  if (net.isIPv6(ip)) {
    return ip === '::' || ip.startsWith('fe80:') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')
  }
  return true
}

/** 内网/环回地址判定（公网鉴权模式或显式开启拦截时生效） */
export function isPrivateOrLoopbackIp(rawIp: string): boolean {
  if (isAlwaysBlockedIp(rawIp)) return true
  const ip = rawIp.toLowerCase().replace(/^::ffff:/, '')
  if (net.isIPv4(ip)) {
    const n = ipv4ToInt(ip)
    if (n === null) return true
    return (
      inCidrV4(n, '127.0.0.0', 8) ||
      inCidrV4(n, '10.0.0.0', 8) ||
      inCidrV4(n, '172.16.0.0', 12) ||
      inCidrV4(n, '192.168.0.0', 16) ||
      inCidrV4(n, '100.64.0.0', 10)
    )
  }
  if (net.isIPv6(ip)) {
    return ip === '::1' || ip.startsWith('fc') || ip.startsWith('fd')
  }
  return false
}

export function shouldBlockPrivateProbe(): boolean {
  if ((process.env.ALLOW_PRIVATE_AI_HOST || '').toLowerCase() === 'true') return false
  if ((process.env.HUOBAO_BLOCK_PRIVATE_PROBE || '').toLowerCase() === 'true') return true
  // 开启访问口令的非桌面部署默认视为公网服务，拦截对宿主机内网的探测
  const hasServerToken = Boolean(process.env.HUOBAO_ACCESS_TOKEN?.trim())
  const isDesktop = process.env.HUOBAO_DESKTOP === '1'
  return hasServerToken && !isDesktop
}

/**
 * 校验连通性测试 URL 安全性，防止利用 /ai-configs/test 发起 SSRF 探测云元数据或内网服务。
 */
export async function assertSafeProbeUrl(rawUrl: string): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new SsrfBlockedError('无效的 Base URL 格式')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfBlockedError('仅支持 http 或 https 协议')
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  if (!hostname) {
    throw new SsrfBlockedError('缺少有效的域名或主机地址')
  }

  // 云元数据域名黑名单
  const lowerHost = hostname.toLowerCase()
  if (lowerHost === 'metadata.google.internal' || lowerHost === 'metadata.tencentyun.com' || lowerHost === '100.100.100.200') {
    throw new SsrfBlockedError('禁止探测云实例元数据服务地址')
  }

  const blockPrivate = shouldBlockPrivateProbe()
  const ipType = net.isIP(hostname)

  if (ipType !== 0) {
    if (isAlwaysBlockedIp(hostname)) {
      throw new SsrfBlockedError('目标地址属于受保护的链路本地或元数据网段，已拒绝访问')
    }
    if (blockPrivate && isPrivateOrLoopbackIp(hostname)) {
      throw new SsrfBlockedError('当前安全策略禁止探测内网或本机回环地址（如需连接局域网模型可设置 ALLOW_PRIVATE_AI_HOST=true）')
    }
    return parsed
  }

  let records: { address: string }[]
  try {
    records = await dns.lookup(hostname, { all: true })
  } catch {
    // DNS 无法解析交由后续网络请求返回自然错误信息
    return parsed
  }

  for (const rec of records) {
    if (isAlwaysBlockedIp(rec.address)) {
      throw new SsrfBlockedError('目标域名解析到受保护的链路本地或元数据地址，已拒绝访问')
    }
    if (blockPrivate && isPrivateOrLoopbackIp(rec.address)) {
      throw new SsrfBlockedError('目标域名解析到内网或回环地址，已被安全策略拦截')
    }
  }

  return parsed
}

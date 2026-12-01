/**
 * 云端临时媒体中转服务（S3 兼容：Cloudflare R2 / 阿里云 OSS / 腾讯云 COS / AWS S3 / MinIO）
 *
 * 解决桌面版或内网服务器无公网 IP（未设 PUBLIC_BASE_URL）时，
 * 上游多模态视频模型（Seedance 参考视频、阿里云百炼 Wan 3.0 参考音视频）无法拉取本地 /static/* 素材的痛点。
 * 使用 Node.js 原生 crypto 实现 AWS Signature V4 上传与预签名下载链接，零外部 SDK 依赖。
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { maskApiKey } from '../routes/aiConfigs.js'
import { DATA_ROOT, STORAGE_ROOT } from '../utils/paths.js'
import { now } from '../utils/response.js'
import { assertSafeProbeUrl } from '../utils/ssrf-guard.js'

const RELAY_SETTINGS_KEY = 'media_relay_config'

export interface MediaRelayConfig {
  enabled: boolean
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  /** 可选自定义公开访问域名（如绑定了 CDN 或公开读桶域名）；为空时自动生成 2 小时有效的 SigV4 预签名 URL */
  publicBaseUrl: string
}

export interface RedactedMediaRelayConfig {
  enabled: boolean
  endpoint: string
  region: string
  bucket: string
  access_key_id: string
  has_secret_key: boolean
  secret_key_masked: string
  public_base_url: string
}

// 进程内缓存已上传文件的中转链接（避免同一集多镜头重复上传同一段参考音视频）
const uploadedRelayCache = new Map<string, { url: string; expiresAt: number }>()

export function getMediaRelayConfig(): MediaRelayConfig {
  const row = db.select().from(schema.appSettings)
    .where(eq(schema.appSettings.key, RELAY_SETTINGS_KEY))
    .get()
  if (!row?.value) {
    return {
      enabled: false,
      endpoint: '',
      region: 'auto',
      bucket: '',
      accessKeyId: '',
      secretAccessKey: '',
      publicBaseUrl: '',
    }
  }
  try {
    const p = JSON.parse(row.value)
    return {
      enabled: Boolean(p?.enabled),
      endpoint: String(p?.endpoint || '').trim(),
      region: String(p?.region || 'auto').trim() || 'auto',
      bucket: String(p?.bucket || '').trim(),
      accessKeyId: String(p?.accessKeyId || '').trim(),
      secretAccessKey: String(p?.secretAccessKey || '').trim(),
      publicBaseUrl: String(p?.publicBaseUrl || '').trim(),
    }
  } catch {
    return {
      enabled: false,
      endpoint: '',
      region: 'auto',
      bucket: '',
      accessKeyId: '',
      secretAccessKey: '',
      publicBaseUrl: '',
    }
  }
}

export function getRedactedMediaRelayConfig(): RedactedMediaRelayConfig {
  const cfg = getMediaRelayConfig()
  return {
    enabled: cfg.enabled,
    endpoint: cfg.endpoint,
    region: cfg.region,
    bucket: cfg.bucket,
    access_key_id: cfg.accessKeyId,
    has_secret_key: Boolean(cfg.secretAccessKey),
    secret_key_masked: maskApiKey(cfg.secretAccessKey),
    public_base_url: cfg.publicBaseUrl,
  }
}

export function saveMediaRelayConfig(input: Record<string, any>): RedactedMediaRelayConfig {
  const prev = getMediaRelayConfig()
  const nextSecret = input.clear_secret_key === true
    ? ''
    : (typeof input.secret_access_key === 'string' && input.secret_access_key.trim() !== ''
        ? input.secret_access_key.trim()
        : prev.secretAccessKey)

  const next: MediaRelayConfig = {
    enabled: 'enabled' in input ? Boolean(input.enabled) : prev.enabled,
    endpoint: 'endpoint' in input ? String(input.endpoint || '').trim() : prev.endpoint,
    region: ('region' in input ? String(input.region || '').trim() : prev.region) || 'auto',
    bucket: 'bucket' in input ? String(input.bucket || '').trim() : prev.bucket,
    accessKeyId: 'access_key_id' in input ? String(input.access_key_id || '').trim() : prev.accessKeyId,
    secretAccessKey: nextSecret,
    publicBaseUrl: 'public_base_url' in input ? String(input.public_base_url || '').trim() : prev.publicBaseUrl,
  }

  const value = JSON.stringify(next)
  db.insert(schema.appSettings)
    .values({ key: RELAY_SETTINGS_KEY, value, updatedAt: now() })
    .onConflictDoUpdate({
      target: schema.appSettings.key,
      set: { value, updatedAt: now() },
    })
    .run()

  uploadedRelayCache.clear()
  return getRedactedMediaRelayConfig()
}

export function isMediaRelayReady(cfg = getMediaRelayConfig()): boolean {
  return Boolean(
    cfg.enabled &&
    cfg.endpoint &&
    cfg.bucket &&
    cfg.accessKeyId &&
    cfg.secretAccessKey,
  )
}

// ─── AWS Signature V4 实现（零外部依赖） ──────────────────────────────────────

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest()
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function encodeRfc3986(str: string): string {
  return encodeURIComponent(str).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function formatAmzDates(date = new Date()): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
  return { amzDate: iso, dateStamp: iso.slice(0, 8) }
}

function deriveSigningKey(secretKey: string, dateStamp: string, region: string, service = 's3'): Buffer {
  const kDate = hmac(`AWS4${secretKey}`, dateStamp)
  const kRegion = hmac(kDate, region)
  const kService = hmac(kRegion, service)
  return hmac(kService, 'aws4_request')
}

/**
 * 构建对象目标 URL：
 * - 阿里云 OSS / 腾讯云 COS 标准域名自动采用 Virtual-Hosted 风格（https://<bucket>.<host>/<key>）
 * - Cloudflare R2 / MinIO / S3 / IP 端点采用通用 Path-Style（https://<host>/<bucket>/<key>）
 */
export function buildS3ObjectUrl(cfg: MediaRelayConfig, objectKey: string): URL {
  const base = new URL(cfg.endpoint)
  const cleanKey = objectKey.split('/').map(encodeRfc3986).join('/')
  const lowerHost = base.hostname.toLowerCase()
  const isVirtualHostedCloud =
    (lowerHost.includes('aliyuncs.com') || lowerHost.includes('myqcloud.com')) &&
    !lowerHost.startsWith(`${cfg.bucket.toLowerCase()}.`)

  if (isVirtualHostedCloud) {
    base.hostname = `${cfg.bucket}.${base.hostname}`
    base.pathname = `${base.pathname.replace(/\/+$/, '')}/${cleanKey}`
  } else {
    base.pathname = `${base.pathname.replace(/\/+$/, '')}/${encodeRfc3986(cfg.bucket)}/${cleanKey}`
  }
  base.search = ''
  return base
}

export function buildSignedPutRequest(
  cfg: MediaRelayConfig,
  objectKey: string,
  body: Buffer,
  contentType: string,
  nowDate = new Date(),
): { url: string; headers: Record<string, string> } {
  const targetUrl = buildS3ObjectUrl(cfg, objectKey)
  const { amzDate, dateStamp } = formatAmzDates(nowDate)
  const payloadHash = sha256Hex(body)
  const region = cfg.region || 'auto'

  const canonicalHeaders =
    `content-type:${contentType}\n` +
    `host:${targetUrl.host}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`
  const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date'

  const canonicalRequest = [
    'PUT',
    targetUrl.pathname,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const signingKey = deriveSigningKey(cfg.secretAccessKey, dateStamp, region, 's3')
  const signature = hmac(signingKey, stringToSign).toString('hex')
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`

  return {
    url: targetUrl.toString(),
    headers: {
      'Content-Type': contentType,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    },
  }
}

export function buildPresignedGetUrl(
  cfg: MediaRelayConfig,
  objectKey: string,
  ttlSeconds = 7200,
  nowDate = new Date(),
): string {
  if (cfg.publicBaseUrl) {
    const cleanKey = objectKey.split('/').map(encodeRfc3986).join('/')
    return `${cfg.publicBaseUrl.replace(/\/+$/, '')}/${cleanKey}`
  }

  const targetUrl = buildS3ObjectUrl(cfg, objectKey)
  const { amzDate, dateStamp } = formatAmzDates(nowDate)
  const region = cfg.region || 'auto'
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`

  const queryEntries: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${cfg.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(ttlSeconds)],
    ['X-Amz-SignedHeaders', 'host'],
  ]
  queryEntries.sort((a, b) => a[0].localeCompare(b[0]))
  const canonicalQuery = queryEntries
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&')

  const canonicalRequest = [
    'GET',
    targetUrl.pathname,
    canonicalQuery,
    `host:${targetUrl.host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n')

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const signingKey = deriveSigningKey(cfg.secretAccessKey, dateStamp, region, 's3')
  const signature = hmac(signingKey, stringToSign).toString('hex')
  return `${targetUrl.origin}${targetUrl.pathname}?${canonicalQuery}&X-Amz-Signature=${signature}`
}

function guessContentType(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.mp4': return 'video/mp4'
    case '.mov': return 'video/quicktime'
    case '.webm': return 'video/webm'
    case '.mp3': return 'audio/mpeg'
    case '.wav': return 'audio/wav'
    case '.m4a': return 'audio/mp4'
    case '.aac': return 'audio/aac'
    case '.png': return 'image/png'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    default: return 'application/octet-stream'
  }
}

function resolveLocalStaticFile(rawPath: string): string {
  const clean = rawPath.trim().replace(/^\/+/, '').split('?')[0]
  const abs = clean.startsWith('static/')
    ? path.resolve(DATA_ROOT, clean)
    : path.resolve(STORAGE_ROOT, clean)
  const allowedRoot = path.resolve(DATA_ROOT) + path.sep
  if (!abs.startsWith(allowedRoot)) {
    throw new Error('非法的本地媒体路径')
  }
  return abs
}

/**
 * 将本地静态媒体按内容哈希上传至云中转桶，并返回可供上游视频模型访问的 HTTPS/HTTP 地址。
 */
export async function uploadLocalMediaToRelay(localRelativePath: string, cfg = getMediaRelayConfig()): Promise<string> {
  if (!isMediaRelayReady(cfg)) {
    throw new Error('云存储临时中转未启用或配置不完整')
  }
  const absPath = resolveLocalStaticFile(localRelativePath)
  const buf = await fsp.readFile(absPath)
  const hash = sha256Hex(buf)
  const ext = path.extname(absPath).toLowerCase() || '.bin'
  const cacheKey = `${cfg.endpoint}|${cfg.bucket}|${hash}${ext}`

  const cached = uploadedRelayCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now() + 300_000) {
    return cached.url
  }

  const objectKey = `huobao-relay/${hash}${ext}`
  const contentType = guessContentType(ext)
  const putReq = buildSignedPutRequest(cfg, objectKey, buf, contentType)

  const resp = await fetch(putReq.url, {
    method: 'PUT',
    headers: putReq.headers,
    body: new Uint8Array(buf),
    signal: AbortSignal.timeout(120_000),
  })

  if (!resp.ok) {
    const errText = (await resp.text().catch(() => '')).slice(0, 200)
    throw new Error(`云存储中转上传失败 (HTTP ${resp.status})${errText ? `: ${errText}` : ''}`)
  }

  const ttlSeconds = 7200
  const signedGetUrl = buildPresignedGetUrl(cfg, objectKey, ttlSeconds)
  uploadedRelayCache.set(cacheKey, {
    url: signedGetUrl,
    expiresAt: Date.now() + ttlSeconds * 1000,
  })
  return signedGetUrl
}

/** 连通性自检：上传 16 字节探针文件并验证预签名读取 */
export async function probeMediaRelayConnection(draftInput?: Record<string, any>): Promise<{ ok: boolean; message: string; previewUrl?: string }> {
  const saved = getMediaRelayConfig()
  const cfg: MediaRelayConfig = draftInput
    ? {
        enabled: true,
        endpoint: String(draftInput.endpoint ?? saved.endpoint).trim(),
        region: String(draftInput.region ?? saved.region).trim() || 'auto',
        bucket: String(draftInput.bucket ?? saved.bucket).trim(),
        accessKeyId: String(draftInput.access_key_id ?? saved.accessKeyId).trim(),
        secretAccessKey: (typeof draftInput.secret_access_key === 'string' && draftInput.secret_access_key.trim())
          ? draftInput.secret_access_key.trim()
          : saved.secretAccessKey,
        publicBaseUrl: String(draftInput.public_base_url ?? saved.publicBaseUrl).trim(),
      }
    : saved

  if (!cfg.endpoint || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new Error('请填写完整的 Endpoint、Bucket、AccessKey ID 与 Secret Access Key')
  }

  const testObjectUrl = buildS3ObjectUrl(cfg, 'huobao-relay/_probe.txt')
  await assertSafeProbeUrl(testObjectUrl.toString())

  const payload = Buffer.from(`huobao-relay-probe-${Date.now()}`, 'utf8')
  const putReq = buildSignedPutRequest(cfg, 'huobao-relay/_probe.txt', payload, 'text/plain')
  const putResp = await fetch(putReq.url, {
    method: 'PUT',
    headers: putReq.headers,
    body: new Uint8Array(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  })

  if (!putResp.ok) {
    const detail = (await putResp.text().catch(() => '')).slice(0, 180)
    return {
      ok: false,
      message: `上传探针失败 (HTTP ${putResp.status})，请核对密钥、Bucket 名称与地域 Endpoint${detail ? `：${detail}` : ''}`,
    }
  }

  const getUrl = buildPresignedGetUrl(cfg, 'huobao-relay/_probe.txt', 300)
  const getResp = await fetch(getUrl, { redirect: 'follow', signal: AbortSignal.timeout(15_000) })
  if (!getResp.ok) {
    return {
      ok: false,
      message: `上传成功但读取验证失败 (HTTP ${getResp.status})，请检查自定义域名或桶读取权限`,
    }
  }

  return {
    ok: true,
    message: '云存储中转读写验证通过，本地参考音视频可自动签发临时外链',
  }
}

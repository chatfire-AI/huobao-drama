import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Hono } from 'hono'
import { maskApiKey } from '../src/routes/aiConfigs.js'
import { hasValidImageMagicBytes } from '../src/routes/upload.js'
import { assertSafeProbeUrl, SsrfBlockedError } from '../src/utils/ssrf-guard.js'
import authRoutes from '../src/routes/auth.js'
import {
  apiAuthMiddleware,
  signPublicStaticUrl,
  staticAuthMiddleware,
} from '../src/middleware/auth.js'

test('maskApiKey redacts secrets while keeping prefix and tail', () => {
  assert.equal(maskApiKey(''), '')
  assert.equal(maskApiKey(null), '')
  assert.equal(maskApiKey('short123'), '****')
  assert.equal(maskApiKey('sk-proj-abcdef1234567890'), 'sk-****7890')
})

test('hasValidImageMagicBytes accepts valid raster headers and rejects spoofed text', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])
  const spoofedHtml = new TextEncoder().encode('<html><script>alert(1)</script></html>')

  assert.equal(hasValidImageMagicBytes(png), true)
  assert.equal(hasValidImageMagicBytes(jpg), true)
  assert.equal(hasValidImageMagicBytes(webp), true)
  assert.equal(hasValidImageMagicBytes(spoofedHtml), false)
})

test('assertSafeProbeUrl blocks cloud metadata always and private IPs when configured', async () => {
  await assert.rejects(
    () => assertSafeProbeUrl('http://169.254.169.254/latest/meta-data/'),
    SsrfBlockedError,
  )
  await assert.rejects(
    () => assertSafeProbeUrl('file:///etc/passwd'),
    SsrfBlockedError,
  )

  const prevBlock = process.env.HUOBAO_BLOCK_PRIVATE_PROBE
  try {
    process.env.HUOBAO_BLOCK_PRIVATE_PROBE = 'true'
    await assert.rejects(
      () => assertSafeProbeUrl('http://127.0.0.1:5679/api/v1/health'),
      SsrfBlockedError,
    )
    await assert.rejects(
      () => assertSafeProbeUrl('http://192.168.1.10:8080/v1/models'),
      SsrfBlockedError,
    )
  } finally {
    if (prevBlock === undefined) delete process.env.HUOBAO_BLOCK_PRIVATE_PROBE
    else process.env.HUOBAO_BLOCK_PRIVATE_PROBE = prevBlock
  }
})

test('optional server access token protects API and allows signed static media URLs', async () => {
  const prevToken = process.env.HUOBAO_ACCESS_TOKEN
  const prevDesktop = process.env.HUOBAO_DESKTOP
  try {
    process.env.HUOBAO_ACCESS_TOKEN = 'test-secret-token-2026'
    delete process.env.HUOBAO_DESKTOP

    const app = new Hono()
    app.get('/api/v1/health', (c) => c.json({ status: 'ok' }))
    app.use('/api/v1/*', apiAuthMiddleware)
    app.route('/api/v1/auth', authRoutes)
    app.get('/api/v1/dramas', (c) => c.json({ code: 0, data: [] }))
    app.use('/static/*', staticAuthMiddleware)
    app.get('/static/uploads/ref.mp4', (c) => c.text('video-bytes'))

    // 1. Health check & auth status are publicly reachable
    const healthResp = await app.request('/api/v1/health')
    assert.equal(healthResp.status, 200)

    const statusBefore = await (await app.request('/api/v1/auth/status')).json() as any
    assert.equal(statusBefore.data.required, true)
    assert.equal(statusBefore.data.authenticated, false)

    // 2. Protected API & unsigned static asset reject unauthenticated access
    const blockedApi = await app.request('/api/v1/dramas')
    assert.equal(blockedApi.status, 401)
    const blockedStatic = await app.request('/static/uploads/ref.mp4')
    assert.equal(blockedStatic.status, 401)

    // 3. Login issues HttpOnly cookie that unlocks API & static
    const loginResp = await app.request('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'test-secret-token-2026' }),
    })
    assert.equal(loginResp.status, 200)
    const cookieHeader = loginResp.headers.get('set-cookie') || ''
    assert.match(cookieHeader, /huobao_session=/)
    assert.match(cookieHeader, /HttpOnly/i)

    const cookiePair = cookieHeader.split(';')[0]
    const authedApi = await app.request('/api/v1/dramas', {
      headers: { Cookie: cookiePair },
    })
    assert.equal(authedApi.status, 200)

    // 4. Upstream video providers can fetch signed static URL without cookies
    const signedUrl = signPublicStaticUrl('https://example.com/static/uploads/ref.mp4', 300)
    const parsedSigned = new URL(signedUrl)
    const signedResp = await app.request(`${parsedSigned.pathname}${parsedSigned.search}`)
    assert.equal(signedResp.status, 200)
    assert.equal(await signedResp.text(), 'video-bytes')
  } finally {
    if (prevToken === undefined) delete process.env.HUOBAO_ACCESS_TOKEN
    else process.env.HUOBAO_ACCESS_TOKEN = prevToken
    if (prevDesktop === undefined) delete process.env.HUOBAO_DESKTOP
    else process.env.HUOBAO_DESKTOP = prevDesktop
  }
})

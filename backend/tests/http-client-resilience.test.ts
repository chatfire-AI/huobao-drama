import test from 'node:test'
import assert from 'node:assert/strict'
import {
  configureGlobalHttpDispatcher,
  extractNetworkErrorCodes,
  fetchWithConnectRetry,
  isPreRequestConnectError,
  swapFiremuxOrigin,
} from '../src/utils/http-client.ts'
import { safeTaskError } from '../src/services/video-download.ts'

test('safeTaskError preserves undici error.cause while redacting secrets and URLs', () => {
  const cause = Object.assign(
    new Error('Connect Timeout Error (attempted address: https://api.firemux.com/v1beta?key=sk-secret123, timeout: 10000ms)'),
    { code: 'UND_ERR_CONNECT_TIMEOUT' },
  )
  const err = new TypeError('fetch failed', { cause })
  const formatted = safeTaskError(err)

  assert.match(formatted, /^fetch failed \[UND_ERR_CONNECT_TIMEOUT:/)
  assert.ok(formatted.includes('[URL omitted]'), formatted)
  assert.ok(!formatted.includes('sk-secret123'), formatted)
  assert.ok(!formatted.includes('api.firemux.com'), formatted)
})

test('isPreRequestConnectError only allows strictly pre-send connect/DNS errors', () => {
  const connectTimeout = new TypeError('fetch failed', {
    cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
  })
  const dnsErr = new TypeError('fetch failed', {
    cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.firemux.com'), { code: 'ENOTFOUND' }),
  })
  const aggregateRefused = new TypeError('fetch failed', {
    cause: new AggregateError([Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })]),
  })
  const headersTimeout = new TypeError('fetch failed', {
    cause: Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }),
  })
  const bodyTimeout = new TypeError('fetch failed', {
    cause: Object.assign(new Error('Body Timeout Error'), { code: 'UND_ERR_BODY_TIMEOUT' }),
  })
  const socketReset = new TypeError('fetch failed', {
    cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
  })
  const abortTimeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })

  assert.equal(isPreRequestConnectError(connectTimeout), true)
  assert.equal(isPreRequestConnectError(dnsErr), true)
  assert.equal(isPreRequestConnectError(aggregateRefused), true)
  assert.deepEqual(extractNetworkErrorCodes(connectTimeout), ['UND_ERR_CONNECT_TIMEOUT'])

  // 发包后等待响应阶段超时或断流绝不自动重试，防止重复扣费
  assert.equal(isPreRequestConnectError(headersTimeout), false)
  assert.equal(isPreRequestConnectError(bodyTimeout), false)
  assert.equal(isPreRequestConnectError(socketReset), false)
  assert.equal(isPreRequestConnectError(abortTimeout), false)
})

test('swapFiremuxOrigin switches between .com/.site and .cn while keeping path and query intact', () => {
  assert.equal(
    swapFiremuxOrigin('https://api.firemux.com/v1beta/models/gemini-3.1-flash-image:generateContent?key=abc'),
    'https://api.firemux.cn/v1beta/models/gemini-3.1-flash-image:generateContent?key=abc',
  )
  assert.equal(
    swapFiremuxOrigin('https://api.chatfire.site/v1/images/generations'),
    'https://api.firemux.cn/v1/images/generations',
  )
  assert.equal(
    swapFiremuxOrigin('https://api.firemux.cn/v1/images/generations'),
    'https://api.firemux.com/v1/images/generations',
  )
  assert.equal(swapFiremuxOrigin('https://api.openai.com/v1/images/generations'), null)
})

test('fetchWithConnectRetry fails over from api.firemux.com to api.firemux.cn on connect timeout', async () => {
  const seenUrls: string[] = []
  const retries: Array<{ attempt: number; failover: boolean; nextUrl: string }> = []
  const form = new FormData()
  form.set('model', 'gpt-image-2')

  const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seenUrls.push(String(input))
    assert.ok(init?.body instanceof FormData)
    if (seenUrls.length === 1) {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
      })
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }) as typeof fetch

  const resp = await fetchWithConnectRetry(
    'https://api.firemux.com/v1beta/models/gemini-3.1-flash-image:generateContent?key=test',
    { method: 'POST', body: form },
    {
      maxRetries: 2,
      backoffMs: [0, 0],
      allowFiremuxFailover: true,
      fetchImpl: mockFetch,
      onRetry: (info) => retries.push({ attempt: info.attempt, failover: info.failover, nextUrl: info.nextUrl }),
    },
  )

  assert.equal(resp.status, 200)
  assert.deepEqual(seenUrls, [
    'https://api.firemux.com/v1beta/models/gemini-3.1-flash-image:generateContent?key=test',
    'https://api.firemux.cn/v1beta/models/gemini-3.1-flash-image:generateContent?key=test',
  ])
  assert.equal(retries.length, 1)
  assert.equal(retries[0].failover, true)
})

test('fetchWithConnectRetry does NOT retry headers timeout (prevents duplicate billing)', async () => {
  let calls = 0
  const mockFetch = (async () => {
    calls++
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }),
    })
  }) as typeof fetch

  await assert.rejects(
    () => fetchWithConnectRetry(
      'https://api.firemux.com/v1/images/generations',
      { method: 'POST' },
      { maxRetries: 2, backoffMs: [0, 0], fetchImpl: mockFetch },
    ),
    /fetch failed/,
  )
  assert.equal(calls, 1)
})

test('configureGlobalHttpDispatcher registers undici dispatcher for direct and proxy env', () => {
  const sym = Symbol.for('undici.globalDispatcher.1')
  const direct = configureGlobalHttpDispatcher({ HUOBAO_CONNECT_TIMEOUT_MS: '25000' }, true)
  assert.equal(direct.proxyEnabled, false)
  assert.equal(direct.connectTimeoutMs, 25_000)
  assert.equal(direct.headersTimeoutMs, 600_000)
  assert.ok((globalThis as any)[sym])

  const proxied = configureGlobalHttpDispatcher({ HTTPS_PROXY: 'http://127.0.0.1:7890' }, true)
  assert.equal(proxied.proxyEnabled, true)
  assert.ok((globalThis as any)[sym])
})

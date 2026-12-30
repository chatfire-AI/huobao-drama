import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { eq } from 'drizzle-orm'

// Isolated SQLite DB and storage root; never touches user data.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'huobao-lxmone-lifecycle-'))
process.env.SQLITE_PATH = path.join(root, 'lxmone.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.STORAGE_PATH = path.join(root, 'static')
process.env.MYSQL_AUTO_IMPORT = 'false'
process.env.FFMPEG_BIN = '/usr/bin/false'
process.env.FFPROBE_BIN = '/usr/bin/false'

const { db, schema } = await import('../src/db/index.js')
const { generateVideo } = await import('../src/services/generation.js')
const aiConfigsRoute = (await import('../src/routes/aiConfigs.js')).default

const ts = new Date().toISOString()
const lxmoneConfig = db.insert(schema.aiServiceConfigs).values({
  serviceType: 'video',
  provider: 'lxmone',
  name: 'lxmone-test',
  baseUrl: 'https://lxmone.xyz/v1',
  apiKey: 'sk-lxmone-lifecycle-secret',
  model: JSON.stringify(['seedance-2.6-flash']),
  isActive: true,
  priority: 10,
  createdAt: ts,
  updatedAt: ts,
}).returning().get()

const sampleMp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)])

const row = (id: number) => db.select().from(schema.sysTask).where(eq(schema.sysTask.id, id)).get()!

async function waitForStatus(id: number, expected: string, timeoutMs = 35_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const current = row(id)
    if (current?.status === expected) return current
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  assert.fail(`Task ${id} did not reach ${expected}: ${JSON.stringify(row(id))}`)
}

test('POST /ai-configs/test probes lxmone.xyz /v1/models with redirect:error and redacts API key', async () => {
  const originalFetch = globalThis.fetch
  const seen: Array<{ url: string; method?: string; redirect?: RequestRedirect; auth?: string }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    seen.push({
      url,
      method: init?.method,
      redirect: init?.redirect,
      auth: headers.get('authorization') ?? undefined,
    })
    return new Response('invalid token sk-probe-secret-9999', { status: 401, statusText: 'Unauthorized' })
  }) as typeof fetch

  try {
    const res = await aiConfigsRoute.request('/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service_type: 'video',
        provider: 'lxmone',
        base_url: 'https://lxmone.xyz/v1',
        api_key: 'sk-probe-secret-9999',
        model: ['seedance-2.6-flash'],
      }),
    })
    assert.equal(res.status, 200)
    const payload = await res.json() as any
    assert.equal(payload.data.status, 401)
    assert.equal(payload.data.reachable, true)
    assert.equal(payload.data.ok, false)
    assert.doesNotMatch(payload.data.response_preview, /sk-probe-secret-9999/)
    assert.match(payload.data.response_preview, /\[redacted\]/)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].url, 'https://lxmone.xyz/v1/models')
    assert.equal(seen[0].method, 'GET')
    assert.equal(seen[0].redirect, 'error')
    assert.equal(seen[0].auth, 'Bearer sk-probe-secret-9999')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('lxmone video submission is strictly single-attempt on 429 with Idempotency-Key and redirect:error', async () => {
  const originalFetch = globalThis.fetch
  let postCount = 0
  let capturedIdempotencyKey = ''
  let capturedRedirect: RequestRedirect | undefined

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === 'https://lxmone.xyz/v1/videos' && init?.method === 'POST') {
      postCount++
      const headers = new Headers(init.headers)
      capturedIdempotencyKey = headers.get('idempotency-key') || ''
      capturedRedirect = init.redirect
      return new Response(JSON.stringify({ error: { message: 'rate limited' } }), {
        status: 429,
        headers: { 'retry-after': '1' },
      })
    }
    throw new Error(`Unexpected fetch to ${url}`)
  }) as typeof fetch

  try {
    const id = await generateVideo({
      prompt: 'Single attempt test shot',
      model: 'seedance-2.6-flash',
      duration: 5,
      resolution: '480p',
      aspectRatio: '16:9',
      configId: lxmoneConfig.id,
    })
    const failed = await waitForStatus(id, 'failed', 5_000)
    assert.equal(postCount, 1, 'billable POST /v1/videos must never be retried automatically')
    assert.ok(capturedIdempotencyKey.length > 0, 'Idempotency-Key header is required')
    assert.equal(capturedRedirect, 'error')
    assert.match(failed.errorMsg || '', /429/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('lxmone video lifecycle handles 429/409 poll backoff, /content redirect with stripped Authorization, and terminal halt on unverified', async () => {
  const originalFetch = globalThis.fetch
  let pollCalls = 0
  const contentCalls: Array<{ url: string; auth?: string; redirect?: RequestRedirect }> = []
  let unverifiedPolls = 0

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)

    if (url === 'https://lxmone.xyz/v1/videos' && init?.method === 'POST') {
      assert.equal(init.redirect, 'error')
      assert.ok(headers.get('idempotency-key'))
      const parsed = JSON.parse(String(init.body || '{}'))
      if (parsed.prompt === 'Unverified terminal halt shot') {
        return new Response(JSON.stringify({ id: 'vid-unverified-1', status: 'queued' }), { status: 200 })
      }
      return new Response(JSON.stringify({ id: 'vid-e2e-1', status: 'queued' }), { status: 200 })
    }

    if (url === 'https://lxmone.xyz/v1/videos/vid-e2e-1' && init?.method === 'GET') {
      assert.equal(init.redirect, 'error')
      pollCalls++
      if (pollCalls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } })
      }
      if (pollCalls === 2) {
        return new Response('result pending', { status: 409, headers: { 'retry-after': '0' } })
      }
      return new Response(JSON.stringify({ id: 'vid-e2e-1', status: 'completed', duration: 6 }), { status: 200 })
    }

    if (url === 'https://lxmone.xyz/v1/videos/vid-e2e-1/content') {
      contentCalls.push({ url, auth: headers.get('authorization') ?? undefined, redirect: init?.redirect })
      return new Response(null, {
        status: 302,
        headers: { location: 'https://cdn.example.test/signed-e2e.mp4?sig=ok' },
      })
    }

    if (url === 'https://cdn.example.test/signed-e2e.mp4?sig=ok') {
      contentCalls.push({ url, auth: headers.get('authorization') ?? undefined, redirect: init?.redirect })
      return new Response(sampleMp4, { status: 200, headers: { 'content-type': 'video/mp4' } })
    }

    if (url === 'https://lxmone.xyz/v1/videos/vid-unverified-1' && init?.method === 'GET') {
      unverifiedPolls++
      return new Response(JSON.stringify({ id: 'vid-unverified-1', status: 'unverified' }), { status: 200 })
    }

    throw new Error(`Unexpected fetch to ${url}`)
  }) as typeof fetch

  try {
    const id1 = await generateVideo({
      prompt: 'Happy path with 429, 409, and /content fallback',
      model: 'seedance-2.6-flash',
      duration: 6,
      resolution: '720p',
      aspectRatio: '16:9',
      configId: lxmoneConfig.id,
    })
    const completed = await waitForStatus(id1, 'completed')
    assert.equal(pollCalls, 3)
    assert.equal(completed.localPath, `static/videos/task-${id1}.mp4`)
    assert.equal(contentCalls.length, 2)
    assert.equal(contentCalls[0].auth, 'Bearer sk-lxmone-lifecycle-secret')
    assert.equal(contentCalls[0].redirect, 'manual')
    assert.equal(contentCalls[1].auth, undefined, 'CDN redirect must strip Authorization')
    assert.equal(contentCalls[1].redirect, 'manual')

    const id2 = await generateVideo({
      prompt: 'Unverified terminal halt shot',
      model: 'seedance-2.6-flash',
      duration: 5,
      resolution: '480p',
      aspectRatio: '16:9',
      configId: lxmoneConfig.id,
    })
    const halted = await waitForStatus(id2, 'failed')
    assert.equal(unverifiedPolls, 1, 'unverified status must halt immediately without polling again')
    assert.equal(halted.errorCode, 'generation_failed')
    assert.match(halted.errorMsg || '', /unverified/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test.after(async () => {
  try {
    ;(db as any).$client?.close?.()
  } catch {
    // ignore close errors
  }
  await fs.rm(root, { recursive: true, force: true })
})

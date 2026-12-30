import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  LXMONE_DEFAULT_BASE_URL,
  LXMONE_IMAGE_MODELS,
  LxmoneImageAdapter,
} from '../src/services/adapters/lxmone-image.js'
import {
  LXMONE_TERMINAL_FAILURE_STATUSES,
  LXMONE_VIDEO_MODELS,
  LxmoneVideoAdapter,
  isLxmoneContentFallbackUrl,
} from '../src/services/adapters/lxmone-video.js'
import { getImageAdapter, getVideoAdapter } from '../src/services/adapters/registry.js'
import { isOfficialProvider } from '../src/services/ai.js'
import { buildProbe } from '../src/routes/aiConfigs.js'
import { downloadVideo, parseRetryAfterMs } from '../src/services/video-download.js'

const imageAdapter = new LxmoneImageAdapter()
const videoAdapter = new LxmoneVideoAdapter()

const baseImageConfig = {
  provider: 'lxmone',
  baseUrl: LXMONE_DEFAULT_BASE_URL,
  apiKey: 'sk-lxmone-test-key-1234',
  model: 'seedream-5.5',
}

const baseVideoConfig = {
  provider: 'lxmone',
  baseUrl: LXMONE_DEFAULT_BASE_URL,
  apiKey: 'sk-lxmone-test-key-1234',
  model: 'seedance-2.6-flash',
}

const sampleMp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(32)])

test('lxmone provider is registered as opt-in image and video adapter (not text)', () => {
  assert.equal(isOfficialProvider('image', 'lxmone'), true)
  assert.equal(isOfficialProvider('video', 'lxmone'), true)
  assert.equal(isOfficialProvider('text', 'lxmone'), false)
  assert.equal(getImageAdapter('lxmone').provider, 'lxmone')
  assert.equal(getVideoAdapter('lxmone').provider, 'lxmone')
  assert.deepEqual([...LXMONE_IMAGE_MODELS], ['seedream-5.5', 'nano-banana-3', 'gpt-image-2.6'])
  assert.deepEqual([...LXMONE_VIDEO_MODELS], [
    'seedance-2.6-flash',
    'seedance-2.6',
    'wan3.0-video',
    'kling-4.5-preview',
    'pixverse-v7',
    'happywan',
  ])
})

test('lxmone buildProbe targets GET https://lxmone.xyz/v1/models with Bearer auth', () => {
  for (const serviceType of ['image', 'video']) {
    const probe = buildProbe(serviceType, 'lxmone', 'https://lxmone.xyz/v1', 'seedance-2.6-flash', 'sk-secret-probe')
    assert.equal(probe.method, 'GET')
    assert.equal(probe.url, 'https://lxmone.xyz/v1/models')
    assert.equal(probe.headers.Authorization, 'Bearer sk-secret-probe')
    assert.equal(probe.body, undefined)
    assert.doesNotMatch(probe.url, /sk-secret-probe/)
  }

  // Also normalizes baseUrl without /v1 suffix
  const normalized = buildProbe('video', 'lxmone', 'https://lxmone.xyz', undefined, 'sk-secret-probe')
  assert.equal(normalized.url, 'https://lxmone.xyz/v1/models')

  // Rejects non-HTTPS or cross-host base URLs so Bearer tokens never leak off-host
  assert.throws(() => buildProbe('video', 'lxmone', 'http://lxmone.xyz/v1', undefined, 'sk-secret-probe'), /https:\/\/lxmone\.xyz\/v1/)
  assert.throws(() => buildProbe('video', 'lxmone', 'https://evil.example/v1', undefined, 'sk-secret-probe'), /https:\/\/lxmone\.xyz\/v1/)
  assert.throws(() => imageAdapter.buildGenerateRequest({ ...baseImageConfig, baseUrl: 'https://evil.example/v1' }, { id: 99, prompt: 'test' }), /https:\/\/lxmone\.xyz\/v1/)
  assert.throws(() => videoAdapter.buildGenerateRequest({ ...baseVideoConfig, baseUrl: 'https://evil.example/v1' }, { id: 99, prompt: 'test' }), /https:\/\/lxmone\.xyz\/v1/)
})

test('LxmoneImageAdapter builds text-to-image, JSON URL edits, and multipart edits requests', () => {
  const t2i = imageAdapter.buildGenerateRequest(baseImageConfig, {
    id: 1,
    model: 'gpt-image-2.6',
    prompt: 'A quiet lantern-lit courtyard at dusk',
    size: '1920x1080',
  })
  assert.equal(t2i.url, 'https://lxmone.xyz/v1/images/generations')
  assert.equal(t2i.method, 'POST')
  assert.equal(t2i.redirect, 'error')
  assert.equal(t2i.headers.Authorization, 'Bearer sk-lxmone-test-key-1234')
  assert.deepEqual(t2i.body, {
    model: 'gpt-image-2.6',
    prompt: 'A quiet lantern-lit courtyard at dusk',
    size: '1920x1088',
    n: 1,
    response_format: 'url',
  })

  const jsonEdit = imageAdapter.buildGenerateRequest(baseImageConfig, {
    id: 2,
    model: 'seedream-5.5',
    prompt: 'Keep the character and switch lighting to dawn',
    size: '1024x1024',
    referenceImages: JSON.stringify(['https://cdn.example.test/ref-1.png']),
  })
  assert.equal(jsonEdit.url, 'https://lxmone.xyz/v1/images/edits')
  assert.equal(jsonEdit.redirect, 'error')
  assert.deepEqual(jsonEdit.body, {
    model: 'seedream-5.5',
    prompt: 'Keep the character and switch lighting to dawn',
    images: ['https://cdn.example.test/ref-1.png'],
    size: '1024x1024',
    n: 1,
    response_format: 'url',
  })

  const pngB64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')
  const multipartEdit = imageAdapter.buildGenerateRequest(baseImageConfig, {
    id: 3,
    model: 'nano-banana-3',
    prompt: 'Studio turnaround portrait',
    size: '1024x1024',
    referenceImages: JSON.stringify([`data:image/png;base64,${pngB64}`]),
  })
  assert.equal(multipartEdit.url, 'https://lxmone.xyz/v1/images/edits')
  assert.equal(multipartEdit.redirect, 'error')
  assert.equal(multipartEdit.headers['Content-Type'], undefined)
  assert.ok(multipartEdit.body instanceof FormData)
  assert.equal((multipartEdit.body as FormData).get('model'), 'nano-banana-3')
  assert.equal((multipartEdit.body as FormData).getAll('image[]').length, 1)

  // Rejects non-HTTPS reference image URLs
  assert.throws(() => imageAdapter.buildGenerateRequest(baseImageConfig, {
    id: 4,
    model: 'seedream-5.5',
    prompt: 'Test',
    referenceImages: JSON.stringify(['http://insecure.example.test/ref.png']),
  }), /HTTPS/)
})

test('LxmoneImageAdapter parses sync URL, base64, async polling, and rejects non-HTTPS URLs', () => {
  assert.deepEqual(
    imageAdapter.parseGenerateResponse({ data: [{ url: 'https://cdn.example.test/out.png' }] }),
    { isAsync: false, imageUrl: 'https://cdn.example.test/out.png' },
  )
  assert.deepEqual(
    imageAdapter.parseGenerateResponse({ data: [{ b64_json: 'AAAA' }] }),
    { isAsync: false, imageUrl: undefined },
  )
  assert.deepEqual(
    imageAdapter.parseGenerateResponse({ task_id: 'img-task-42', status: 'queued' }),
    { isAsync: true, taskId: 'img-task-42' },
  )
  assert.throws(
    () => imageAdapter.parseGenerateResponse({ data: [{ url: 'http://insecure.example.test/out.png' }] }),
    /non-HTTPS/,
  )

  const pollReq = imageAdapter.buildPollRequest(baseImageConfig, 'img-task-42')
  assert.equal(pollReq.url, 'https://lxmone.xyz/v1/images/tasks/img-task-42')
  assert.equal(pollReq.redirect, 'error')
  assert.deepEqual(
    imageAdapter.parsePollResponse({ status: 'completed', data: [{ url: 'https://cdn.example.test/done.png' }] }),
    { status: 'completed', imageUrl: 'https://cdn.example.test/done.png' },
  )
  assert.equal(imageAdapter.parsePollResponse({ status: 'failed', error: { message: 'policy' } }).status, 'failed')
})

test('LxmoneVideoAdapter builds single-attempt POST /v1/videos with Idempotency-Key and redirect:error for all 6 per-second models', () => {
  const seedanceFlash = videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 10,
    model: 'seedance-2.6-flash',
    prompt: 'Slow dolly push into a rainy alleyway',
    duration: 8,
    resolution: '720p',
    aspectRatio: '16:9',
    referenceImageUrls: JSON.stringify(['https://cdn.example.test/char.png']),
    referenceVideoUrls: JSON.stringify(['https://cdn.example.test/motion.mp4']),
    referenceAudioUrls: JSON.stringify(['https://cdn.example.test/voice.mp3']),
  })
  assert.equal(seedanceFlash.url, 'https://lxmone.xyz/v1/videos')
  assert.equal(seedanceFlash.method, 'POST')
  assert.equal(seedanceFlash.redirect, 'error')
  assert.equal(seedanceFlash.singleAttempt, true)
  assert.equal(seedanceFlash.headers.Authorization, 'Bearer sk-lxmone-test-key-1234')
  assert.match(seedanceFlash.headers['Idempotency-Key'], /^huobao-lxmone-10-/)
  assert.deepEqual(seedanceFlash.body, {
    model: 'seedance-2.6-flash',
    prompt: 'Slow dolly push into a rainy alleyway',
    duration: 8,
    resolution: '720p',
    aspect_ratio: '16:9',
    reference_images: ['https://cdn.example.test/char.png'],
    reference_videos: ['https://cdn.example.test/motion.mp4'],
    reference_audios: ['https://cdn.example.test/voice.mp3'],
  })

  // seedance-2.6 supports generate_audio and clamps 480p -> 720p
  const seedance26 = videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 11,
    model: 'seedance-2.6',
    prompt: 'Sunrise over misty peaks',
    duration: 6,
    resolution: '480p',
    aspectRatio: '9:16',
    generateAudio: true,
  })
  assert.equal(seedance26.body.resolution, '720p')
  assert.equal(seedance26.body.generate_audio, true)

  // wan3.0-video accepts adaptive -> auto
  const wan3 = videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 12,
    model: 'wan3.0-video',
    prompt: 'Ink wash crane soaring across clouds',
    duration: 5,
    resolution: '1080p',
    aspectRatio: 'adaptive',
  })
  assert.equal(wan3.body.aspect_ratio, 'auto')
  assert.equal(wan3.body.resolution, '1080p')

  // kling-4.5-preview clamps min 10s, maps unsupported 720p -> 480p, rejects reference videos/audios
  const kling = videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 13,
    model: 'kling-4.5-preview',
    prompt: 'Close-up dialogue scene',
    duration: 5,
    resolution: '720p',
    firstFrameUrl: 'https://cdn.example.test/first.png',
    lastFrameUrl: 'https://cdn.example.test/last.png',
  })
  assert.equal(kling.body.duration, 10)
  assert.equal(kling.body.resolution, '480p')
  assert.deepEqual(kling.body.reference_images, ['https://cdn.example.test/first.png', 'https://cdn.example.test/last.png'])

  assert.throws(() => videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 14,
    model: 'kling-4.5-preview',
    prompt: 'Test',
    referenceVideoUrls: JSON.stringify(['https://cdn.example.test/ref.mp4']),
  }), /不支持参考视频/)

  // pixverse-v7 allows up to 60s and rejects mixing firstFrame with reference media
  const pixverse = videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 15,
    model: 'pixverse-v7',
    prompt: 'Long tracking shot',
    duration: 60,
    resolution: '2K',
    generateAudio: true,
  })
  assert.equal(pixverse.body.duration, 60)
  assert.equal(pixverse.body.resolution, '2K')
  assert.equal(pixverse.body.generate_audio, true)

  assert.throws(() => videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 16,
    model: 'pixverse-v7',
    prompt: 'Mixed',
    firstFrameUrl: 'https://cdn.example.test/first.png',
    referenceAudioUrls: JSON.stringify(['https://cdn.example.test/audio.mp3']),
  }), /不能与/)

  // happywan uses canonical seconds key and supports up to 45s
  const happywan = videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 17,
    model: 'happywan',
    prompt: 'Wide establishing shot',
    duration: 45,
    resolution: '1080p',
    aspectRatio: '21:9',
  })
  assert.equal(happywan.body.seconds, 45)
  assert.equal(happywan.body.duration, undefined)
  assert.equal(happywan.body.aspect_ratio, '21:9')

  // Rejects unlisted model IDs and rejects non-HTTPS or Base64 reference URLs
  assert.throws(() => videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 18,
    model: 'unsupported-flat-line',
    prompt: 'Test',
  }), /仅支持按秒官转模型/)

  assert.throws(() => videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 19,
    model: 'seedance-2.6-flash',
    prompt: 'Test',
    referenceImageUrls: JSON.stringify(['data:image/png;base64,AAAA']),
  }), /HTTPS/)

  assert.throws(() => videoAdapter.buildGenerateRequest(baseVideoConfig, {
    id: 20,
    model: 'seedance-2.6-flash',
    prompt: 'Test',
    referenceImageUrls: JSON.stringify(['http://insecure.example.test/ref.png']),
  }), /HTTPS/)
})

test('LxmoneVideoAdapter halts on all terminal failure statuses and supports /content fallback', () => {
  assert.deepEqual(
    videoAdapter.parseGenerateResponse({ id: 'vid_abc_123', status: 'queued' }),
    { isAsync: true, taskId: 'vid_abc_123' },
  )

  const pollReq = videoAdapter.buildPollRequest(baseVideoConfig, 'vid_abc_123')
  assert.equal(pollReq.url, 'https://lxmone.xyz/v1/videos/vid_abc_123')
  assert.equal(pollReq.method, 'GET')
  assert.equal(pollReq.redirect, 'error')

  const contentReq = videoAdapter.buildContentRequest(baseVideoConfig, 'vid_abc_123')
  assert.equal(contentReq.url, 'https://lxmone.xyz/v1/videos/vid_abc_123/content')
  assert.equal(contentReq.method, 'GET')
  assert.equal(contentReq.redirect, 'manual')
  assert.equal(contentReq.headers.Authorization, 'Bearer sk-lxmone-test-key-1234')

  assert.deepEqual(videoAdapter.parsePollResponse({ status: 'queued' }), { status: 'pending' })
  assert.deepEqual(videoAdapter.parsePollResponse({ status: 'in_progress' }), { status: 'processing' })

  for (const terminal of ['failed', 'unverified', 'cancelled', 'canceled', 'expired', 'rejected']) {
    assert.ok(LXMONE_TERMINAL_FAILURE_STATUSES.has(terminal))
    const parsed = videoAdapter.parsePollResponse({
      status: terminal,
      error: { code: 'upstream_halt', message: `halted:${terminal}` },
    })
    assert.equal(parsed.status, 'failed', `expected terminal halt for status=${terminal}`)
    assert.match(parsed.error || '', new RegExp(terminal))
  }

  // Completed with direct HTTPS URL
  assert.deepEqual(
    videoAdapter.parsePollResponse({
      status: 'completed',
      duration: 10,
      metadata: { direct_url: 'https://cdn.example.test/out.mp4?sig=1' },
    }),
    { status: 'completed', videoUrl: 'https://cdn.example.test/out.mp4?sig=1', duration: 10 },
  )

  // Completed without direct URL or with /v1/videos/{id}/content triggers /content fallback
  assert.deepEqual(
    videoAdapter.parsePollResponse({ status: 'completed', duration: 8 }),
    { status: 'completed', videoUrl: undefined, duration: 8 },
  )
  assert.deepEqual(
    videoAdapter.parsePollResponse({ status: 'completed', url: '/v1/videos/vid_abc_123/content', duration: 8 }),
    { status: 'completed', videoUrl: undefined, duration: 8 },
  )
  assert.equal(isLxmoneContentFallbackUrl('https://lxmone.xyz/v1/videos/vid_abc_123/content'), true)
  assert.equal(isLxmoneContentFallbackUrl('https://cdn.example.test/video.mp4'), false)

  // Rejects non-HTTPS direct video URLs
  const insecure = videoAdapter.parsePollResponse({
    status: 'completed',
    video_url: 'http://insecure.example.test/out.mp4',
  })
  assert.equal(insecure.status, 'failed')
  assert.match(insecure.error || '', /non-HTTPS/)
})

test('downloadVideo with manualRedirects + httpsOnly strips Authorization on CDN hops and blocks HTTP redirects', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lxmone-download-'))
  try {
    const calls: Array<{ url: string; auth?: string; redirect?: RequestRedirect }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      calls.push({ url, auth: headers.get('authorization') ?? undefined, redirect: init?.redirect })
      if (url === 'https://lxmone.xyz/v1/videos/vid-1/content') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cdn.example.test/media/vid-1.mp4?sig=valid' },
        })
      }
      if (url === 'https://cdn.example.test/media/vid-1.mp4?sig=valid') {
        return new Response(sampleMp4, { status: 200, headers: { 'content-type': 'video/mp4' } })
      }
      return new Response('not found', { status: 404 })
    }

    const saved = await downloadVideo('https://lxmone.xyz/v1/videos/vid-1/content', 101, {
      root,
      headers: { Authorization: 'Bearer sk-lxmone-secret' },
      httpsOnly: true,
      manualRedirects: true,
      fetchImpl: mockFetch,
    })

    assert.equal(saved, 'static/videos/task-101.mp4')
    assert.equal(calls.length, 2)
    assert.equal(calls[0].auth, 'Bearer sk-lxmone-secret')
    assert.equal(calls[0].redirect, 'manual')
    assert.equal(calls[1].url, 'https://cdn.example.test/media/vid-1.mp4?sig=valid')
    assert.equal(calls[1].auth, undefined, 'Authorization must be stripped on CDN redirect hop')
    assert.equal(calls[1].redirect, 'manual')

    // Rejects initial HTTP URL when httpsOnly=true
    await assert.rejects(
      downloadVideo('http://lxmone.xyz/v1/videos/vid-1/content', 102, {
        root,
        httpsOnly: true,
        manualRedirects: true,
        fetchImpl: mockFetch,
      }),
      /Only HTTPS/,
    )

    // Rejects HTTPS -> HTTP downgrade redirect
    const downgradeFetch: typeof fetch = async () => new Response(null, {
      status: 302,
      headers: { location: 'http://cdn.example.test/downgrade.mp4' },
    })
    await assert.rejects(
      downloadVideo('https://lxmone.xyz/v1/videos/vid-1/content', 103, {
        root,
        headers: { Authorization: 'Bearer sk-lxmone-secret' },
        httpsOnly: true,
        manualRedirects: true,
        fetchImpl: downgradeFetch,
      }),
      /Only HTTPS redirect/,
    )

    // Retries on 429 with Retry-After and 409 conflict
    let transientAttempt = 0
    const retryFetch: typeof fetch = async () => {
      transientAttempt++
      if (transientAttempt === 1) return new Response('rate limit', { status: 429, headers: { 'retry-after': '0' } })
      if (transientAttempt === 2) return new Response('not ready', { status: 409 })
      return new Response(sampleMp4, { status: 200 })
    }
    const retried = await downloadVideo('https://lxmone.xyz/v1/videos/vid-2/content', 104, {
      root,
      attempts: 3,
      retryDelayMs: 1,
      httpsOnly: true,
      manualRedirects: true,
      fetchImpl: retryFetch,
    })
    assert.equal(retried, 'static/videos/task-104.mp4')
    assert.equal(transientAttempt, 3)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test('parseRetryAfterMs parses integer seconds, HTTP-date, and clamps bounds', () => {
  assert.equal(parseRetryAfterMs('5'), 5000)
  assert.equal(parseRetryAfterMs('120', 60_000), 60_000)
  assert.equal(parseRetryAfterMs('invalid'), null)
  const futureDate = new Date(Date.now() + 3000).toUTCString()
  const parsed = parseRetryAfterMs(futureDate, 60_000)
  assert.ok(parsed !== null && parsed >= 0 && parsed <= 5000)
})

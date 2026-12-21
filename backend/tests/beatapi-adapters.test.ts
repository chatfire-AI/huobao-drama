import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BeatAPIImageAdapter } from '../src/services/adapters/beatapi-image.ts'
import { BeatAPIVideoAdapter } from '../src/services/adapters/beatapi-video.ts'
import { getImageAdapter, getVideoAdapter } from '../src/services/adapters/registry.ts'
import { isOfficialProvider } from '../src/services/ai.ts'
import { joinProviderUrl } from '../src/services/adapters/url.ts'
import {
  resolveImageReferenceInputs,
  resolveVideoImageInput,
  resolveVideoImageInputs,
} from '../src/services/generation.ts'

const imageAdapter = new BeatAPIImageAdapter()
const videoAdapter = new BeatAPIVideoAdapter()

const baseConfig = {
  provider: 'beatapi',
  baseUrl: 'https://api.beatapi.io',
  apiKey: 'sk-beatapi-test-secret-value-1234',
  model: 'muse-image-2',
}

describe('BeatAPI Adapter registration', () => {
  it('registers beatapi in image and video adapter registries and officialProviders', () => {
    assert.equal(getImageAdapter('beatapi').provider, 'beatapi')
    assert.equal(getVideoAdapter('beatapi').provider, 'beatapi')
    assert.equal(isOfficialProvider('image', 'beatapi'), true)
    assert.equal(isOfficialProvider('video', 'beatapi'), true)
    assert.equal(isOfficialProvider('text', 'beatapi'), false)
  })
})

describe('BeatAPIImageAdapter', () => {
  it('builds POST /v1/images/tasks for muse-image-2 without unsupported resolution', () => {
    const req = imageAdapter.buildGenerateRequest(baseConfig, {
      id: 1,
      model: 'muse-image-2',
      prompt: 'A cinematic portrait under neon rain',
      size: '1920x1080',
      referenceImages: JSON.stringify(['https://cdn.example.com/char.png']),
    })

    assert.equal(req.method, 'POST')
    assert.equal(req.url, 'https://api.beatapi.io/v1/images/tasks')
    assert.equal(req.headers.Authorization, 'Bearer sk-beatapi-test-secret-value-1234')
    assert.deepEqual(req.body, {
      model: 'muse-image-2',
      prompt: 'A cinematic portrait under neon rain',
      aspect_ratio: '16:9',
      images: ['https://cdn.example.com/char.png'],
    })
  })

  it('includes resolution for nano-banana-3 and derives aspect_ratio from size', () => {
    const req = imageAdapter.buildGenerateRequest(
      { ...baseConfig, model: 'nano-banana-3' },
      {
        id: 2,
        model: 'nano-banana-3',
        prompt: 'Studio product photo',
        size: '1080x1920',
      },
    )

    assert.equal(req.body.model, 'nano-banana-3')
    assert.equal(req.body.aspect_ratio, '9:16')
    assert.equal(req.body.resolution, '2K')
  })

  it('rejects data URL reference images without leaking base64 bytes', () => {
    const fakeBase64 = 'data:image/png;base64,AAAABBBBCCCCDDDDEEEEFFFF'
    assert.throws(
      () => imageAdapter.buildGenerateRequest(baseConfig, {
        id: 3,
        model: 'muse-image-2',
        prompt: 'Edit portrait',
        referenceImages: JSON.stringify([fakeBase64]),
      }),
      (err: Error) => {
        assert.match(err.message, /HTTPS URL/)
        assert.doesNotMatch(err.message, /AAAABBBB/)
        return true
      },
    )
  })

  it('parses async task creation, polling states, and sanitizes failed errors', () => {
    const created = imageAdapter.parseGenerateResponse({ data: { id: 'task_img_001', status: 'queued' } })
    assert.deepEqual(created, { isAsync: true, taskId: 'task_img_001' })

    const pollReq = imageAdapter.buildPollRequest(baseConfig, 'task_img_001')
    assert.equal(pollReq.method, 'GET')
    assert.equal(pollReq.url, 'https://api.beatapi.io/v1/tasks/task_img_001')

    assert.deepEqual(
      imageAdapter.parsePollResponse({ data: { status: 'queued' } }),
      { status: 'pending' },
    )
    assert.deepEqual(
      imageAdapter.parsePollResponse({ data: { status: 'processing' } }),
      { status: 'processing' },
    )
    assert.deepEqual(
      imageAdapter.parsePollResponse({
        data: {
          status: 'succeeded',
          output: { media: [{ type: 'image', url: 'https://cdn.beatapi.io/out/1.png' }] },
        },
      }),
      { status: 'completed', imageUrl: 'https://cdn.beatapi.io/out/1.png' },
    )

    const failed = imageAdapter.parsePollResponse({
      data: {
        status: 'failed',
        error_code: 'content_policy',
        error_message: 'Rejected for sk-beatapi-test-secret-value-1234 with data:image/png;base64,SECRETBYTES',
      },
    })
    assert.equal(failed.status, 'failed')
    assert.doesNotMatch(failed.error || '', /sk-beatapi-test-secret/)
    assert.doesNotMatch(failed.error || '', /SECRETBYTES/)
  })
})

describe('BeatAPIVideoAdapter', () => {
  const videoConfig = { ...baseConfig, model: 'seedance-2.6' }

  it('builds POST /v1/videos/tasks for seedance-2.6 with first/last frames', () => {
    const req = videoAdapter.buildGenerateRequest(videoConfig, {
      id: 10,
      model: 'seedance-2.6',
      prompt: 'Camera tracks across a misty mountain ridge',
      firstFrameUrl: 'https://cdn.example.com/start.png',
      lastFrameUrl: 'https://cdn.example.com/end.png',
      duration: 8,
      aspectRatio: '16:9',
      resolution: '1080p',
      generateAudio: true,
    })

    assert.equal(req.method, 'POST')
    assert.equal(req.url, 'https://api.beatapi.io/v1/videos/tasks')
    assert.deepEqual(req.body, {
      model: 'seedance-2.6',
      prompt: 'Camera tracks across a misty mountain ridge',
      duration: 8,
      resolution: '1080p',
      aspect_ratio: '16:9',
      generate_audio: true,
      images: ['https://cdn.example.com/start.png', 'https://cdn.example.com/end.png'],
    })
  })

  it('maps muse-video-2 frame input to reference_images and enforces 720p', () => {
    const req = videoAdapter.buildGenerateRequest(
      { ...videoConfig, model: 'muse-video-2' },
      {
        id: 11,
        model: 'muse-video-2',
        prompt: 'A neon-lit rainy street dolly shot',
        firstFrameUrl: 'https://cdn.example.com/frame.png',
        duration: 8,
        resolution: '1080p',
        aspectRatio: '9:16',
        generateAudio: false,
      },
    )

    assert.equal(req.body.resolution, '720p')
    assert.equal(req.body.generate_audio, false)
    assert.equal(req.body.images, undefined)
    assert.deepEqual(req.body.reference_images, ['https://cdn.example.com/frame.png'])
  })

  it('supports multimodal reference inputs on happywan up to 45s', () => {
    const req = videoAdapter.buildGenerateRequest(
      { ...videoConfig, model: 'happywan' },
      {
        id: 12,
        model: 'happywan',
        prompt: 'Continuous one-take chase sequence',
        referenceImageUrls: JSON.stringify(['https://cdn.example.com/ref1.png']),
        referenceAudioUrls: JSON.stringify(['https://cdn.example.com/voice.mp3']),
        duration: 45,
        resolution: '720p',
        aspectRatio: '16:9',
      },
    )

    assert.equal(req.body.duration, 45)
    assert.deepEqual(req.body.reference_images, ['https://cdn.example.com/ref1.png'])
    assert.deepEqual(req.body.reference_audios, ['https://cdn.example.com/voice.mp3'])
  })

  it('rejects data URL video references without leaking base64 content', () => {
    assert.throws(
      () => videoAdapter.buildGenerateRequest(videoConfig, {
        id: 13,
        model: 'seedance-2.6',
        prompt: 'Animate scene',
        firstFrameUrl: 'data:image/jpeg;base64,SENSITIVEBASE64PAYLOAD',
      }),
      (err: Error) => {
        assert.match(err.message, /HTTPS URL/)
        assert.doesNotMatch(err.message, /SENSITIVEBASE64PAYLOAD/)
        return true
      },
    )
  })

  it('parses video task creation, polling completion, and failure redaction', () => {
    const created = videoAdapter.parseGenerateResponse({ data: { id: 'task_vid_001', status: 'queued' } })
    assert.deepEqual(created, { isAsync: true, taskId: 'task_vid_001' })

    const completed = videoAdapter.parsePollResponse({
      data: {
        status: 'succeeded',
        output: {
          duration: 8,
          media: [{ type: 'video', url: 'https://cdn.beatapi.io/out/clip.mp4', duration: 8 }],
        },
      },
    })
    assert.deepEqual(completed, {
      status: 'completed',
      videoUrl: 'https://cdn.beatapi.io/out/clip.mp4',
      duration: 8,
    })

    const failed = videoAdapter.parsePollResponse({
      data: {
        status: 'failed',
        error_code: 'upstream_timeout',
        error_message: 'Failed with sk-beatapi-test-secret-value-1234',
      },
    })
    assert.equal(failed.status, 'failed')
    assert.doesNotMatch(failed.error || '', /sk-beatapi-test-secret/)
  })

  it('sets draft: true automatically for kling-v4.5-preview at 480p', () => {
    const req480 = videoAdapter.buildGenerateRequest(
      { ...videoConfig, model: 'kling-v4.5-preview' },
      {
        id: 14,
        model: 'kling-v4.5-preview',
        prompt: 'Fast draft preview shot',
        duration: 5,
        resolution: '480p',
        aspectRatio: '16:9',
      },
    )
    assert.equal(req480.body.resolution, '480p')
    assert.equal(req480.body.draft, true)

    const req1080 = videoAdapter.buildGenerateRequest(
      { ...videoConfig, model: 'kling-v4.5-preview' },
      {
        id: 15,
        model: 'kling-v4.5-preview',
        prompt: 'Full HD shot',
        duration: 5,
        resolution: '1080p',
        aspectRatio: '16:9',
      },
    )
    assert.equal(req1080.body.resolution, '1080p')
    assert.equal(req1080.body.draft, undefined)
  })

  it('fails closed when unsupported reference inputs are passed to kling-v4.5-preview', () => {
    assert.throws(
      () => videoAdapter.buildGenerateRequest(
        { ...videoConfig, model: 'kling-v4.5-preview' },
        {
          id: 16,
          model: 'kling-v4.5-preview',
          prompt: 'Do not silently drop reference images',
          referenceImageUrls: JSON.stringify(['https://cdn.example.com/ref.png']),
        },
      ),
      /不支持多模态参考素材/,
    )

    assert.throws(
      () => videoAdapter.buildGenerateRequest(
        videoConfig,
        {
          id: 17,
          model: 'seedance-2.6',
          prompt: 'Do not silently drop referenceFileUrl or referenceLinkUrl',
          referenceFileUrl: 'https://cdn.example.com/script.pdf',
        },
      ),
      /不支持参考文件/,
    )

    assert.throws(
      () => videoAdapter.buildGenerateRequest(
        videoConfig,
        {
          id: 18,
          model: 'muse-video-2',
          prompt: 'Do not silently drop referenceLinkUrl',
          referenceLinkUrl: 'https://example.com/page',
        },
      ),
      /不支持参考文件/,
    )
  })
})

describe('BeatAPI probe URL and reference media URL preservation', () => {
  it('constructs BeatAPI probe URL without encoding ? into %3F and rejects 401/403 as unreachable', () => {
    const routeSrc = readFileSync(new URL('../src/routes/aiConfigs.ts', import.meta.url), 'utf8')
    const url = `${joinProviderUrl('https://api.beatapi.io', '/v1', '/tasks')}?limit=1`
    assert.equal(url, 'https://api.beatapi.io/v1/tasks?limit=1')
    assert.doesNotMatch(url, /%3F/i)
    assert.match(routeSrc, /`\$\{joinProviderUrl\(baseUrl, '\/v1', '\/tasks'\)\}\?limit=1`/)
    assert.match(routeSrc, /isBeatApiAuthError/)
  })

  it('preserves HTTPS URLs and resolves local static paths via PUBLIC_BASE_URL for beatapi', async () => {
    const prevBase = process.env.PUBLIC_BASE_URL
    process.env.PUBLIC_BASE_URL = 'https://media.example.com'
    try {
      const imageRefs = await resolveImageReferenceInputs('beatapi', [
        'https://cdn.example.com/hero.png',
        'static/images/frame1.png',
      ])
      assert.equal(imageRefs[0], 'https://cdn.example.com/hero.png')
      assert.match(imageRefs[1], /^https:\/\/media\.example\.com\/static\/images\/frame1\.png/)

      const firstFrame = await resolveVideoImageInput('beatapi', 'static/images/start.png')
      assert.ok(firstFrame)
      assert.match(firstFrame, /^https:\/\/media\.example\.com\/static\/images\/start\.png/)

      const videoRefs = await resolveVideoImageInputs('beatapi', ['https://cdn.example.com/ref.png'])
      assert.deepEqual(videoRefs, ['https://cdn.example.com/ref.png'])
    } finally {
      if (prevBase === undefined) {
        delete process.env.PUBLIC_BASE_URL
      } else {
        process.env.PUBLIC_BASE_URL = prevBase
      }
    }
  })
})

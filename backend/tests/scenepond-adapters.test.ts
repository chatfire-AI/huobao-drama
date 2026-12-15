import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ScenepondImageAdapter } from '../src/services/adapters/scenepond-image'
import { ScenepondVideoAdapter } from '../src/services/adapters/scenepond-video'

const baseConfig = {
  provider: 'scenepond',
  baseUrl: 'https://open.scenepond.ai',
  apiKey: 'sk-test-key',
  model: 'scenepond-js/seedance-2.5/text-to-video',
}

test('registry wires ScenepondImageAdapter and ScenepondVideoAdapter under scenepond', () => {
  const registry = readFileSync(
    new URL('../src/services/adapters/registry.ts', import.meta.url),
    'utf8',
  )
  assert.match(registry, /scenepond:\s*new ScenepondImageAdapter\(\)/)
  assert.match(registry, /scenepond:\s*new ScenepondVideoAdapter\(\)/)
})

test('ScenepondImageAdapter routes text-to-image to /edit when referenceImages are provided', () => {
  const adapter = new ScenepondImageAdapter()
  const req = adapter.buildGenerateRequest(
    { ...baseConfig, model: 'bytedance/seedream/v5.5/text-to-image' },
    {
      id: 11,
      prompt: '女主角定妆立绘，现代都市风衣',
      size: '1080x1920',
      referenceImages: JSON.stringify(['data:image/png;base64,iVBORw0KGgo=']),
    },
  )
  assert.equal(req.url, 'https://open.scenepond.ai/v1/tasks')
  assert.equal(req.method, 'POST')
  assert.equal(req.body.model, 'bytedance/seedream/v5.5/edit')
  assert.equal(req.body.parameters.aspect_ratio, '9:16')
  assert.deepEqual(req.body.parameters.image_urls, ['data:image/png;base64,iVBORw0KGgo='])
})

test('ScenepondVideoAdapter supports HappyWan 45s long takes and auto-switches modality suffix', () => {
  const adapter = new ScenepondVideoAdapter()
  const req = adapter.buildGenerateRequest(
    { ...baseConfig, model: 'alibaba/happywan-jh/text-to-video' },
    {
      id: 22,
      prompt: '@图片1 与 @图片2 在雨夜天台持续 45 秒激烈对峙',
      duration: 45,
      aspectRatio: '9:16',
      resolution: '720p',
      generateAudio: true,
      referenceImageUrls: JSON.stringify([
        'data:image/png;base64,AAAA',
        'data:image/png;base64,BBBB',
      ]),
    },
  )
  assert.equal(req.url, 'https://open.scenepond.ai/v1/tasks')
  assert.equal(req.body.model, 'alibaba/happywan-jh/reference-to-video')
  assert.equal(req.body.parameters.duration, 45)
  assert.equal(req.body.parameters.aspect_ratio, '9:16')
  assert.equal(req.body.parameters.resolution, '720p')
  assert.equal(req.body.parameters.prompt, '图1 与 图2 在雨夜天台持续 45 秒激烈对峙')
  assert.deepEqual(req.body.parameters.image_urls, [
    'data:image/png;base64,AAAA',
    'data:image/png;base64,BBBB',
  ])
})

test('ScenepondVideoAdapter parses async task receipt, polling status, and relative signed artifact URL', () => {
  const adapter = new ScenepondVideoAdapter()
  const gen = adapter.parseGenerateResponse({ task_id: 'task_sp_001', status: 'queued' })
  assert.deepEqual(gen, { isAsync: true, taskId: 'task_sp_001' })

  const pollReq = adapter.buildPollRequest(baseConfig, 'task_sp_001')
  assert.equal(pollReq.url, 'https://open.scenepond.ai/v1/tasks/task_sp_001')

  const pollPending = adapter.parsePollResponse({ task_id: 'task_sp_001', status: 'processing' })
  assert.equal(pollPending.status, 'processing')

  const pollDone = adapter.parsePollResponse({ task_id: 'task_sp_001', status: 'succeeded' })
  assert.equal(pollDone.status, 'completed')

  const artReq = adapter.buildArtifactsRequest(baseConfig, 'task_sp_001')
  assert.equal(artReq.url, 'https://open.scenepond.ai/v1/tasks/task_sp_001/artifacts')

  const videoUrl = adapter.extractVideoUrl(
    {
      artifacts: [
        {
          key: 'video',
          type: 'video',
          content_url: '/v1/tasks/task_sp_001/artifacts/video/content?access=sig_123',
        },
      ],
    },
    baseConfig.baseUrl,
  )
  assert.equal(
    videoUrl,
    'https://open.scenepond.ai/v1/tasks/task_sp_001/artifacts/video/content?access=sig_123',
  )
})

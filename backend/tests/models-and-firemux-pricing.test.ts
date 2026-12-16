import { test } from 'node:test'
import assert from 'node:assert/strict'
import { VolcEngineVideoAdapter } from '../src/services/adapters/volcengine-video.js'
import { MiniMaxVideoAdapter } from '../src/services/adapters/minimax-video.js'
import { SandaiVideoAdapter } from '../src/services/adapters/sandai-video.js'
import { OpenAIImageAdapter } from '../src/services/adapters/openai-image.js'
import { GeminiImageAdapter } from '../src/services/adapters/gemini-image.js'
import { VolcEngineImageAdapter } from '../src/services/adapters/volcengine-image.js'
import { isOfficialProvider, getTextProviderBaseUrl } from '../src/services/ai.js'
import {
  isFiremuxBaseUrl,
  calculateFiremuxTextCost,
  calculateFiremuxImageCost,
  calculateFiremuxVideoCost,
} from '../src/services/firemux-pricing.js'

const baseCfg = (provider: string, baseUrl: string, model: string) => ({
  id: 1,
  provider,
  baseUrl,
  apiKey: 'test-key',
  model,
})

test('VolcEngineVideoAdapter supports Seedance 2.5 (up to 30s & 1080p) and Seedance 2.0', () => {
  const adapter = new VolcEngineVideoAdapter()

  const req25 = adapter.buildGenerateRequest(
    baseCfg('volcengine', 'https://api.firemux.com/volcengine', 'doubao-seedance-2-5-flash-261115'),
    { id: 1, model: 'doubao-seedance-2-5-flash-261115', prompt: 'hero walks', duration: 25, resolution: '1080p', aspectRatio: '16:9' },
  )
  assert.equal((req25.body as any).model, 'doubao-seedance-2-5-flash-261115')
  assert.equal((req25.body as any).duration, 25)
  assert.equal((req25.body as any).resolution, '1080p')

  const req25Std = adapter.buildGenerateRequest(
    baseCfg('volcengine', 'https://api.firemux.com/volcengine', 'doubao-seedance-2-5-260628'),
    { id: 2, model: 'doubao-seedance-2-5-260628', prompt: 'battle scene', duration: 35, resolution: '720p', aspectRatio: '16:9' },
  )
  assert.equal((req25Std.body as any).duration, 30)
  assert.equal((req25Std.body as any).resolution, '720p')

  const req20 = adapter.buildGenerateRequest(
    baseCfg('volcengine', 'https://api.firemux.com/volcengine', 'doubao-seedance-2-0-mini-260615'),
    { id: 3, model: 'doubao-seedance-2-0-mini-260615', prompt: 'short scene', duration: 25, resolution: '1080p', aspectRatio: '16:9' },
  )
  assert.equal((req20.body as any).duration, 15)
  assert.equal((req20.body as any).resolution, '720p')
})

test('MiniMaxVideoAdapter maps resolutions safely for MiniMax-H3-Max (480P/768P) vs MiniMax-H3 (768P/2K)', () => {
  const adapter = new MiniMaxVideoAdapter()

  const max480 = adapter.buildGenerateRequest(
    baseCfg('minimax', 'https://api.firemux.com/minimax', 'MiniMax-H3-Max'),
    { id: 1, model: 'MiniMax-H3-Max', prompt: 'scene', duration: 8, resolution: '480p' },
  )
  assert.equal((max480.body as any).resolution, '480P')

  const max1080 = adapter.buildGenerateRequest(
    baseCfg('minimax', 'https://api.firemux.com/minimax', 'MiniMax-H3-Max'),
    { id: 2, model: 'MiniMax-H3-Max', prompt: 'scene', duration: 8, resolution: '1080p' },
  )
  assert.equal((max1080.body as any).resolution, '768P')

  const std1080 = adapter.buildGenerateRequest(
    baseCfg('minimax', 'https://api.firemux.com/minimax', 'MiniMax-H3'),
    { id: 3, model: 'MiniMax-H3', prompt: 'scene', duration: 8, resolution: '1080p' },
  )
  assert.equal((std1080.body as any).resolution, '2K')

  // MiniMax-H3-Fire 支持 480P/768P/1080P/2K 全四档及 4~30s 时长
  const fire480 = adapter.buildGenerateRequest(
    baseCfg('minimax', 'https://api.firemux.cn/minimax', 'MiniMax-H3-Fire'),
    { id: 4, model: 'MiniMax-H3-Fire', prompt: 'scene', duration: 24, resolution: '480p' },
  )
  assert.equal((fire480.body as any).resolution, '480P')
  assert.equal((fire480.body as any).duration, 24)

  const fire1080 = adapter.buildGenerateRequest(
    baseCfg('minimax', 'https://api.firemux.cn/minimax', 'MiniMax-H3-Fire'),
    { id: 5, model: 'MiniMax-H3-Fire', prompt: 'scene', duration: 35, resolution: '1080p' },
  )
  assert.equal((fire1080.body as any).resolution, '1080P')
  assert.equal((fire1080.body as any).duration, 30)

  const fire2k = adapter.buildGenerateRequest(
    baseCfg('minimax', 'https://api.firemux.cn/minimax', 'MiniMax-H3-Fire'),
    { id: 6, model: 'MiniMax-H3-Fire', prompt: 'scene', duration: 8, resolution: '2k' },
  )
  assert.equal((fire2k.body as any).resolution, '2K')
})

test('SandaiVideoAdapter supports magi-2 T2V, single-image I2V, F2F, R2V and polling', () => {
  const adapter = new SandaiVideoAdapter()
  assert.equal(isOfficialProvider('video', 'sandai'), true)

  // R2V 多模态参考（含 21:9、30s 上限与免费素材）
  const r2v = adapter.buildGenerateRequest(
    baseCfg('sandai', 'https://api.firemux.cn/sandai', 'magi-2'),
    {
      id: 1,
      model: 'magi-2',
      prompt: 'hero running',
      duration: 28,
      resolution: '720p',
      aspectRatio: '21:9',
      referenceImageUrls: JSON.stringify(['https://cdn.test/1.png']),
      referenceVideoUrls: JSON.stringify(['https://cdn.test/ref.mp4']),
      referenceAudioUrls: JSON.stringify(['https://cdn.test/voice.mp3']),
    },
  )
  assert.equal(r2v.url, 'https://api.firemux.cn/sandai/api/v3/contents/generations/tasks')
  assert.equal((r2v.body as any).model, 'magi-2')
  assert.equal((r2v.body as any).resolution, '1080p')
  assert.equal((r2v.body as any).duration, 28)
  assert.equal((r2v.body as any).ratio, '21:9')
  assert.equal((r2v.body as any).generate_audio, true)
  assert.equal((r2v.body as any).content.length, 4)

  // 纯单图 I2V 不传 role，且 21:9 回退为 16:9
  const i2v = adapter.buildGenerateRequest(
    baseCfg('sandai', 'https://api.firemux.cn/sandai', 'magi-2'),
    { id: 2, model: 'magi-2', prompt: 'camera pan', firstFrameUrl: 'https://cdn.test/first.png', duration: 2, aspectRatio: '21:9' },
  )
  assert.equal((i2v.body as any).duration, 4)
  assert.equal((i2v.body as any).ratio, '16:9')
  assert.deepEqual((i2v.body as any).content[1], { type: 'image_url', image_url: { url: 'https://cdn.test/first.png' } })

  assert.deepEqual(adapter.parseGenerateResponse({ id: 'magi-task-1' }), { isAsync: true, taskId: 'magi-task-1' })
  assert.equal(
    adapter.buildPollRequest(baseCfg('sandai', 'https://api.firemux.cn/sandai', 'magi-2'), 'magi-task-1').url,
    'https://api.firemux.cn/sandai/api/v3/contents/generations/tasks/magi-task-1',
  )
  assert.deepEqual(
    adapter.parsePollResponse({ id: 'magi-task-1', status: 'succeeded', duration: 8, content: { video_url: 'https://cdn.test/out.mp4' } }),
    { status: 'completed', videoUrl: 'https://cdn.test/out.mp4', duration: 8 },
  )
  assert.equal(adapter.parsePollResponse({ status: 'expired' }).status, 'failed')
})

test('Image adapters support gpt-image-2.5/2.6, gemini-nano-banana-2.1, and doubao-seedream-5-5', () => {
  const openai = new OpenAIImageAdapter()
  const gpt26 = openai.buildGenerateRequest(
    baseCfg('openai', 'https://api.firemux.com', 'gpt-image-2.6-sunburst'),
    { id: 1, model: 'gpt-image-2.6-sunburst', prompt: 'cyberpunk street', size: '1920x1080' },
  )
  assert.equal((gpt26.body as any).model, 'gpt-image-2.6-sunburst')
  assert.equal((gpt26.body as any).size, '1920x1088')
  assert.equal((gpt26.body as any).response_format, undefined)

  const gemini = new GeminiImageAdapter()
  const banana = gemini.buildGenerateRequest(
    baseCfg('gemini', 'https://api.firemux.com', 'gemini-nano-banana-2.1'),
    { id: 2, model: 'gemini-nano-banana-2.1', prompt: 'anime heroine', size: '1920x1080' },
  )
  assert.match(banana.url, /\/v1beta\/models\/gemini-nano-banana-2\.1:generateContent/)

  const volc = new VolcEngineImageAdapter()
  const seedream = volc.buildGenerateRequest(
    baseCfg('volcengine', 'https://api.firemux.com/volcengine', 'doubao-seedream-5-5-261028'),
    {
      id: 3,
      model: 'doubao-seedream-5-5-261028',
      prompt: 'ancient palace',
      size: '1920x1080',
      referenceImages: JSON.stringify(['data:image/png;base64,AAAA']),
    },
  )
  assert.equal((seedream.body as any).model, 'doubao-seedream-5-5-261028')
  assert.equal((seedream.body as any).size, '1920x1080')
  assert.equal((seedream.body as any).watermark, false)
  assert.equal((seedream.body as any).image, 'data:image/png;base64,AAAA')
})

test('Anthropic Claude is supported as an official text provider', () => {
  assert.equal(isOfficialProvider('text', 'anthropic'), true)
  assert.equal(isOfficialProvider('image', 'anthropic'), false)
  assert.equal(
    getTextProviderBaseUrl(baseCfg('anthropic', 'https://api.firemux.com', 'claude-sonnet-5-5')),
    'https://api.firemux.com/v1',
  )
})

test('Firemux pricing engine computes text, image, and video costs accurately and skips non-Firemux URLs', async () => {
  assert.equal(isFiremuxBaseUrl('https://api.firemux.com'), true)
  assert.equal(isFiremuxBaseUrl('https://api.firemux.cn/volcengine'), true)
  assert.equal(isFiremuxBaseUrl('https://api.openai.com'), false)

  const nonFiremux = await calculateFiremuxTextCost({
    baseUrl: 'https://api.openai.com',
    model: 'gpt-6.1-terra',
    inputTokens: 10_000,
    outputTokens: 2_000,
  })
  assert.equal(nonFiremux, null)

  const textCost = await calculateFiremuxTextCost({
    baseUrl: 'https://api.firemux.com',
    model: 'claude-sonnet-5-5',
    inputTokens: 100_000,
    outputTokens: 10_000,
  })
  assert.ok(textCost)
  // 0.1M * $2 + 0.01M * $10 = $0.20 + $0.10 = $0.30
  assert.equal(textCost.cost_usd, 0.3)
  assert.equal(textCost.service_type, 'text')

  const imgSeedream = await calculateFiremuxImageCost({
    baseUrl: 'https://api.firemux.com/volcengine',
    model: 'doubao-seedream-5-5-261028',
    count: 1,
  })
  assert.ok(imgSeedream)
  assert.ok(imgSeedream.cost_usd > 0.03 && imgSeedream.cost_usd < 0.04)

  const imgGpt26 = await calculateFiremuxImageCost({
    baseUrl: 'https://api.firemux.com',
    model: 'gpt-image-2.6-sunburst',
    count: 1,
  })
  assert.ok(imgGpt26)
  // $0.08 * 0.85 = $0.068
  assert.equal(imgGpt26.cost_usd, 0.068)

  const vidMinimax = await calculateFiremuxVideoCost({
    baseUrl: 'https://api.firemux.com/minimax',
    model: 'MiniMax-H3-Max',
    duration: 10,
    resolution: '720p',
  })
  assert.ok(vidMinimax)
  // 10s * 768P ($0.08/s) * 0.90 = $0.72
  assert.equal(vidMinimax.cost_usd, 0.72)

  // MiniMax-H3-Fire 1080P + 参考视频 4s + 7 张参考图 (2 张超额 * $0.03) * 0.40 折扣
  const vidFire = await calculateFiremuxVideoCost({
    baseUrl: 'https://api.firemux.cn/minimax',
    model: 'MiniMax-H3-Fire',
    duration: 5,
    resolution: '1080p',
    usage: { output_seconds: 5, input_seconds: 4, input_image_count: 7 },
  })
  assert.ok(vidFire)
  // ((5 + 4) * 0.11 + 2 * 0.03) * 0.40 = (0.99 + 0.06) * 0.40 = $0.42
  assert.equal(vidFire.cost_usd, 0.42)

  // HappyWan Prime 720P + 参考视频 5s (0.6x)
  const vidHappyPrime = await calculateFiremuxVideoCost({
    baseUrl: 'https://api.firemux.cn/qwen',
    model: 'happywan-prime',
    duration: 5,
    resolution: '720p',
    usage: { output_video_duration: 5, input_video_duration: 5 },
  })
  assert.ok(vidHappyPrime)
  // 5 * 0.14 + 5 * (0.14 * 0.6) = 0.70 + 0.42 = $1.12
  assert.equal(vidHappyPrime.cost_usd, 1.12)

  // Sand.ai MAGI-2 1080p $0.09/s（参考素材免费）
  const vidMagi = await calculateFiremuxVideoCost({
    baseUrl: 'https://api.firemux.cn/sandai',
    model: 'magi-2',
    duration: 8,
    resolution: '1080p',
  })
  assert.ok(vidMagi)
  assert.equal(vidMagi.cost_usd, 0.72)

  // GPT-6.3 Astra ($8 / $40 per 1M, 无折扣)
  const gpt63Cost = await calculateFiremuxTextCost({
    baseUrl: 'https://api.firemux.cn',
    model: 'gpt-6.3-astra',
    inputTokens: 100_000,
    outputTokens: 10_000,
  })
  assert.ok(gpt63Cost)
  // 0.1M * $8 + 0.01M * $40 = $1.20
  assert.equal(gpt63Cost.cost_usd, 1.2)

  const vidSeedance25 = await calculateFiremuxVideoCost({
    baseUrl: 'https://api.firemux.com/volcengine',
    model: 'doubao-seedance-2-5-flash-261115',
    duration: 10,
    resolution: '720p',
    aspectRatio: '16:9',
  })
  assert.ok(vidSeedance25)
  // 10 * 1280 * 720 * 24 / 1024 = 216,000 tokens -> 0.216 * 6.86567164 ≈ $1.483
  assert.ok(vidSeedance25.cost_usd > 1.4 && vidSeedance25.cost_usd < 1.6)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { VolcEngineVideoAdapter } from '../src/services/adapters/volcengine-video.js'
import { MiniMaxVideoAdapter } from '../src/services/adapters/minimax-video.js'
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
  assert.equal(imgGpt26.cost_usd, 0.08)

  const vidMinimax = await calculateFiremuxVideoCost({
    baseUrl: 'https://api.firemux.com/minimax',
    model: 'MiniMax-H3-Max',
    duration: 10,
    resolution: '720p',
  })
  assert.ok(vidMinimax)
  // 10s * 768P ($0.08/s) = $0.80
  assert.equal(vidMinimax.cost_usd, 0.8)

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

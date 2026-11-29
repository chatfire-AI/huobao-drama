/**
 * 火山引擎图片 Adapter 参考图透传回归测试
 *
 * 缺陷背景：generateImage 链路（generation.ts normalizeReferenceImages）会把
 * 参考 static 路径 / 远程 URL 统一压缩成 data:image/...;base64, data URL 并
 * JSON 序列化传给 adapter；openai（multipart edits）与 gemini（inline_data）
 * 都消费了参考图，唯独 volcengine-image 曾完全忽略 —— 用户带参考图生图时
 * 参考图被静默丢弃，请求退化为纯文生图。
 *
 * 厂商 API 事实（docs.volcengine.com/docs/82379/1541523）：
 * /api/v3/images/generations 的 image 参数（string / string[]）支持参考图，
 * Base64 形式要求保留 data:image/<格式>;base64, 前缀 —— 与归一化产物一致。
 *
 * 该透传已随上游 de19695 落地（buildGenerateRequest 解析 referenceImages 后
 * 按 image 参数透传：单张 string、多张 string[]）；本文件作为行为回归测试
 * 锁定：参考图不再被静默丢弃、无参考图不产生 image 字段、非法 JSON 回退
 * 纯文生图不中断生成。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { VolcEngineImageAdapter } from '../src/services/adapters/volcengine-image'

const adapter = new VolcEngineImageAdapter()
const config = {
  provider: 'volcengine',
  baseUrl: 'https://ark.cn-beijing.volces.com',
  apiKey: 'sk-test',
  model: 'doubao-seedream-5-0-260128',
}

const REF_A = 'data:image/png;base64,aGVsbG8='
const REF_B = 'data:image/jpeg;base64,d29ybGQ='

test('multiple reference images are forwarded via the official image parameter as string[]', () => {
  const request = adapter.buildGenerateRequest(config, {
    id: 1,
    model: 'doubao-seedream-5-0-260128',
    prompt: '参考图中的女孩走进房间',
    size: '1024x1024',
    referenceImages: JSON.stringify([REF_A, REF_B]),
  })

  assert.equal(request.url, 'https://ark.cn-beijing.volces.com/api/v3/images/generations')
  assert.equal(request.method, 'POST')
  // 参考图必须以官方 image 参数透传，data: 前缀按厂商要求原样保留
  assert.deepEqual(request.body.image, [REF_A, REF_B])
  // 其余字段不受影响
  assert.equal(request.body.model, 'doubao-seedream-5-0-260128')
  assert.equal(request.body.prompt, '参考图中的女孩走进房间')
  assert.equal(request.body.size, '1024x1024')
})

test('single reference image is forwarded as the string form of the image parameter', () => {
  const request = adapter.buildGenerateRequest(config, {
    id: 4,
    prompt: '单张参考图生图',
    size: '1024x1024',
    referenceImages: JSON.stringify([REF_A]),
  })

  assert.equal(request.body.image, REF_A)
})

test('text-to-image request keeps no image field when there are no references', () => {
  const request = adapter.buildGenerateRequest(config, {
    id: 2,
    prompt: '纯文生图',
    size: '1024x1024',
    referenceImages: null,
  })

  assert.ok(!('image' in request.body))
  assert.equal(request.body.prompt, '纯文生图')
})

test('malformed referenceImages falls back to text-to-image without throwing', () => {
  const request = adapter.buildGenerateRequest(config, {
    id: 3,
    prompt: '参考图数据损坏时不应中断生成',
    size: '1024x1024',
    referenceImages: 'not-a-json-array',
  })

  assert.ok(!('image' in request.body))
  assert.equal(request.body.prompt, '参考图数据损坏时不应中断生成')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTextModelFetch,
  isOpenAIModel,
  isOpenAIReasoningModel,
} from '../src/agents/text-fetch-patches.js'

function createCaptureFetch() {
  let capturedBody: any = null
  const mockFetch = (async (_input: any, init?: any) => {
    capturedBody = init?.body ? JSON.parse(String(init.body)) : null
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  return { mockFetch, getBody: () => capturedBody }
}

test('OpenAI model and reasoning model detection covers gpt-6.1-sol and excludes non-OpenAI families', () => {
  assert.equal(isOpenAIModel('gpt-6.1-sol'), true)
  assert.equal(isOpenAIModel('openai/gpt-6.1-sol'), true)
  assert.equal(isOpenAIModel('gpt-5.6-sol'), true)
  assert.equal(isOpenAIModel('gpt-4o'), true)
  assert.equal(isOpenAIModel('o3-mini'), true)
  assert.equal(isOpenAIModel('o4-mini'), true)
  assert.equal(isOpenAIModel('chatgpt-4o-latest'), true)

  assert.equal(isOpenAIReasoningModel('gpt-6.1-sol'), true)
  assert.equal(isOpenAIReasoningModel('gpt-6-astra'), true)
  assert.equal(isOpenAIReasoningModel('gpt-5.4'), true)
  assert.equal(isOpenAIReasoningModel('o1'), true)
  assert.equal(isOpenAIReasoningModel('o3'), true)
  assert.equal(isOpenAIReasoningModel('o4-mini'), true)
  assert.equal(isOpenAIReasoningModel('gpt-5-chat-latest'), false)
  assert.equal(isOpenAIReasoningModel('gpt-4o'), false)

  for (const nonOpenAI of ['deepseek-v4-pro', 'qwen3.8-max', 'kimi-k3.1-pro', 'MiniMax-M3.1-Flash', 'glm-5.1', 'doubao-seed-2-0-pro', 'gemini-3.8-flash', 'claude-sonnet-5-5', 'omni-1']) {
    assert.equal(isOpenAIModel(nonOpenAI), false, `expected ${nonOpenAI} not to match OpenAI`)
    assert.equal(isOpenAIReasoningModel(nonOpenAI), false, `expected ${nonOpenAI} not to match OpenAI reasoning`)
  }
})

test('OpenAI model via Firemux relay (gpt-6.1-sol) omits thinking, enable_thinking, reasoning_effort, and max_tokens', async () => {
  const { mockFetch, getBody } = createCaptureFetch()
  const patchedFetch = buildTextModelFetch({
    providerName: 'openai',
    baseURL: 'https://api.firemux.com/v1',
    modelName: 'gpt-6.1-sol',
    thinkingOffEnabled: true,
    defaultMaxTokens: 16384,
    baseFetch: mockFetch,
  })
  assert.ok(patchedFetch)

  await patchedFetch('https://api.firemux.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: 'gpt-6.1-sol',
      messages: [{ role: 'user', content: 'hello' }],
    }),
  })

  const sent = getBody()
  assert.equal(sent.model, 'gpt-6.1-sol')
  assert.equal('thinking' in sent, false)
  assert.equal('enable_thinking' in sent, false)
  assert.equal('reasoning_effort' in sent, false)
  assert.equal('max_tokens' in sent, false)
  assert.equal('max_completion_tokens' in sent, false)
})

test('OpenAI reasoning model (gpt-6.1-sol) migrates SDK-emitted max_tokens to max_completion_tokens', async () => {
  const { mockFetch, getBody } = createCaptureFetch()
  const patchedFetch = buildTextModelFetch({
    providerName: 'openai',
    baseURL: 'https://api.firemux.com/v1',
    modelName: 'gpt-6.1-sol',
    thinkingOffEnabled: true,
    defaultMaxTokens: 16384,
    baseFetch: mockFetch,
  })
  assert.ok(patchedFetch)

  await patchedFetch('https://api.firemux.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: 'gpt-6.1-sol',
      messages: [{ role: 'user', content: 'hello' }],
      max_tokens: 8192,
    }),
  })

  const sent = getBody()
  assert.equal('max_tokens' in sent, false)
  assert.equal(sent.max_completion_tokens, 8192)
  assert.equal('thinking' in sent, false)
})

test('Non-OpenAI model via relay (deepseek-v4-pro) keeps thinking-off patch and max_tokens injection', async () => {
  const { mockFetch, getBody } = createCaptureFetch()
  const patchedFetch = buildTextModelFetch({
    providerName: 'openai',
    baseURL: 'https://api.firemux.com/v1',
    modelName: 'deepseek-v4-pro',
    thinkingOffEnabled: true,
    defaultMaxTokens: 16384,
    baseFetch: mockFetch,
  })
  assert.ok(patchedFetch)

  await patchedFetch('https://api.firemux.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: 'deepseek-v4-pro',
      messages: [{ role: 'user', content: 'hello' }],
    }),
  })

  const sent = getBody()
  assert.deepEqual(sent.thinking, { type: 'disabled' })
  assert.equal(sent.enable_thinking, false)
  assert.equal(sent.reasoning_effort, 'none')
  assert.equal(sent.max_tokens, 16384)
})

test('Gemini 3+ via relay still injects thinkingLevel and maxOutputTokens', async () => {
  const { mockFetch, getBody } = createCaptureFetch()
  const patchedFetch = buildTextModelFetch({
    providerName: 'gemini',
    baseURL: 'https://api.firemux.com/v1beta',
    modelName: 'gemini-3.8-flash',
    temperature: 0.5,
    thinkingOffEnabled: true,
    defaultMaxTokens: 16384,
    baseFetch: mockFetch,
  })
  assert.ok(patchedFetch)

  await patchedFetch('https://api.firemux.com/v1beta/models/gemini-3.8-flash:generateContent', {
    method: 'POST',
    body: JSON.stringify({
      contents: [{ parts: [{ text: 'hello' }] }],
    }),
  })

  const sent = getBody()
  assert.deepEqual(sent.generationConfig.thinkingConfig, { thinkingLevel: 'low' })
  assert.equal(sent.generationConfig.temperature, 0.5)
  assert.equal(sent.generationConfig.maxOutputTokens, 16384)
})

test('Anthropic via relay skips both thinking-off and max_tokens patches', async () => {
  const { mockFetch, getBody } = createCaptureFetch()
  const patchedFetch = buildTextModelFetch({
    providerName: 'anthropic',
    baseURL: 'https://api.firemux.com/v1',
    modelName: 'claude-sonnet-5-5',
    thinkingOffEnabled: true,
    defaultMaxTokens: 16384,
    baseFetch: mockFetch,
  })
  assert.equal(patchedFetch, mockFetch)

  await patchedFetch!('https://api.firemux.com/v1/messages', {
    method: 'POST',
    body: JSON.stringify({
      model: 'claude-sonnet-5-5',
      messages: [{ role: 'user', content: 'hello' }],
    }),
  })
  const sent = getBody()
  assert.equal('thinking' in sent, false)
  assert.equal('max_tokens' in sent, false)
})

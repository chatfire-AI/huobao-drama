import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createOpenAI } from '@ai-sdk/openai'
import {
  buildTextModelFetch,
  isOpenAIModel,
  isOpenAIReasoningModel,
  shouldUseOpenAIResponsesAPI,
  withOpenAIResponsesDefaults,
} from '../src/agents/text-fetch-patches.js'

function createCaptureFetch(responseFactory?: (url: string, body: any) => Response) {
  let capturedUrl = ''
  let capturedBody: any = null
  const mockFetch = (async (input: any, init?: any) => {
    capturedUrl = String(typeof input === 'string' ? input : input?.url || '')
    capturedBody = init?.body ? JSON.parse(String(init.body)) : null
    if (responseFactory) return responseFactory(capturedUrl, capturedBody)
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
  return { mockFetch, getUrl: () => capturedUrl, getBody: () => capturedBody }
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

test('shouldUseOpenAIResponsesAPI routes OpenAI reasoning models to /v1/responses and keeps chat models on /v1/chat/completions', () => {
  for (const model of [
    'gpt-6.3-astra',
    'gpt-6.1-terra',
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-terra',
    'gpt-5.4',
    'o1',
    'o3',
    'o4-mini',
    'openai/gpt-6.3-astra',
  ]) {
    assert.equal(shouldUseOpenAIResponsesAPI('openai', model), true, `expected ${model} to use Responses API`)
  }

  for (const [provider, model] of [
    ['openai', 'deepseek-v4-pro'],
    ['openai', 'gpt-4o'],
    ['openai', 'gpt-5-chat-latest'],
    ['openai', 'gpt-6-chat-latest'],
    ['volcengine', 'gpt-6.3-astra'],
    ['gemini', 'gemini-4-argon'],
    ['anthropic', 'claude-sonnet-5-5'],
  ]) {
    assert.equal(shouldUseOpenAIResponsesAPI(provider, model), false, `expected ${provider}/${model} to stay on chat API`)
  }
})

test('OpenAI reasoning model on /v1/responses strips temperature/top_p, migrates max_tokens, and enforces stateless encrypted reasoning', async () => {
  const { mockFetch, getBody } = createCaptureFetch()
  const patchedFetch = buildTextModelFetch({
    providerName: 'openai',
    baseURL: 'https://api.firemux.com/v1',
    modelName: 'gpt-6.3-astra',
    temperature: 0.7,
    thinkingOffEnabled: true,
    defaultMaxTokens: 16384,
    baseFetch: mockFetch,
  })
  assert.ok(patchedFetch)

  await patchedFetch('https://api.firemux.com/v1/responses', {
    method: 'POST',
    body: JSON.stringify({
      model: 'gpt-6.3-astra',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
      temperature: 0,
      top_p: 0.9,
      max_tokens: 4096,
    }),
  })

  const sent = getBody()
  assert.equal('temperature' in sent, false)
  assert.equal('top_p' in sent, false)
  assert.equal('max_tokens' in sent, false)
  assert.equal(sent.max_output_tokens, 4096)
  assert.equal(sent.store, false)
  assert.deepEqual(sent.include, ['reasoning.encrypted_content'])
  assert.equal('thinking' in sent, false)
  assert.equal('enable_thinking' in sent, false)
  assert.equal('reasoning_effort' in sent, false)
})

test('OpenAI reasoning model on /v1/chat/completions skips configured temperature and strips SDK temperature/top_p', async () => {
  const { mockFetch, getBody } = createCaptureFetch()
  const patchedFetch = buildTextModelFetch({
    providerName: 'openai',
    baseURL: 'https://api.firemux.com/v1',
    modelName: 'gpt-6.1-terra',
    temperature: 0.7,
    thinkingOffEnabled: true,
    defaultMaxTokens: 16384,
    baseFetch: mockFetch,
  })
  assert.ok(patchedFetch)

  await patchedFetch('https://api.firemux.com/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: 'gpt-6.1-terra',
      messages: [{ role: 'user', content: 'hello' }],
      temperature: 0,
      top_p: 0.95,
    }),
  })

  const sent = getBody()
  assert.equal('temperature' in sent, false)
  assert.equal('top_p' in sent, false)
  assert.equal('thinking' in sent, false)
})

test('withOpenAIResponsesDefaults configures @ai-sdk/openai gpt-6.3-astra for stateless developer-role /v1/responses tool calling (generate + stream + multi-step)', async () => {
  const generateResponse = () => new Response(JSON.stringify({
    id: 'resp_test_1',
    object: 'response',
    status: 'completed',
    model: 'gpt-6.3-astra',
    output: [{
      type: 'message',
      id: 'msg_1',
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'ok', annotations: [] }],
    }],
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })

  const streamResponse = () => new Response(
    [
      'event: response.created',
      'data: {"type":"response.created","response":{"id":"resp_stream_1","model":"gpt-6.3-astra","created_at":1700000000}}',
      '',
      'event: response.completed',
      'data: {"type":"response.completed","response":{"id":"resp_stream_1","model":"gpt-6.3-astra","status":"completed","output":[],"usage":{"input_tokens":10,"output_tokens":5,"total_tokens":15}}}',
      '',
    ].join('\n'),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  )

  const { mockFetch, getUrl, getBody } = createCaptureFetch((_url, body) =>
    body?.stream ? streamResponse() : generateResponse(),
  )
  const patchedFetch = buildTextModelFetch({
    providerName: 'openai',
    baseURL: 'https://api.firemux.com/v1',
    modelName: 'gpt-6.3-astra',
    temperature: 0.6,
    thinkingOffEnabled: true,
    defaultMaxTokens: 16384,
    baseFetch: mockFetch,
  })
  const provider = createOpenAI({
    baseURL: 'https://api.firemux.com/v1',
    apiKey: 'test-key',
    fetch: patchedFetch,
  } as any)
  const model = withOpenAIResponsesDefaults(provider.responses('gpt-6.3-astra'))

  // 1. doGenerate with system prompt + temperature: 0 + tool
  await model.doGenerate({
    prompt: [
      { role: 'system', content: 'You are a screenwriter.' },
      { role: 'user', content: [{ type: 'text', text: 'Rewrite ep 1.' }] },
    ],
    temperature: 0,
    topP: 0.9,
    tools: [{
      type: 'function',
      name: 'read_episode_script',
      description: 'Read episode script',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }],
  })

  assert.equal(getUrl(), 'https://api.firemux.com/v1/responses')
  const genBody = getBody()
  assert.equal(genBody.model, 'gpt-6.3-astra')
  assert.equal(genBody.store, false)
  assert.deepEqual(genBody.include, ['reasoning.encrypted_content'])
  assert.equal(genBody.input[0].role, 'developer')
  assert.equal(genBody.tools[0].name, 'read_episode_script')
  assert.equal('temperature' in genBody, false)
  assert.equal('top_p' in genBody, false)
  assert.equal('thinking' in genBody, false)
  assert.equal('max_tokens' in genBody, false)

  // 2. doStream with multi-step tool call + tool result must send full items (no item_reference)
  const streamResult = await model.doStream({
    prompt: [
      { role: 'system', content: 'You are a screenwriter.' },
      { role: 'user', content: [{ type: 'text', text: 'Rewrite ep 1.' }] },
      {
        role: 'assistant',
        content: [{
          type: 'tool-call',
          toolCallId: 'call_123',
          toolName: 'read_episode_script',
          input: {},
        }],
      },
      {
        role: 'tool',
        content: [{
          type: 'tool-result',
          toolCallId: 'call_123',
          toolName: 'read_episode_script',
          output: { type: 'json', value: { content: 'Scene 1' } },
        }],
      },
    ],
    temperature: 0,
    tools: [{
      type: 'function',
      name: 'read_episode_script',
      description: 'Read episode script',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    }],
  })
  // Drain stream to avoid open reader handles
  const reader = streamResult.stream.getReader()
  while (!(await reader.read()).done) {}

  assert.equal(getUrl(), 'https://api.firemux.com/v1/responses')
  const streamBody = getBody()
  assert.equal(streamBody.stream, true)
  assert.equal(streamBody.store, false)
  assert.deepEqual(streamBody.include, ['reasoning.encrypted_content'])
  assert.equal('temperature' in streamBody, false)
  assert.equal(streamBody.input.some((item: any) => item.type === 'item_reference'), false)
  assert.equal(streamBody.input.some((item: any) => item.type === 'function_call' && item.call_id === 'call_123'), true)
  assert.equal(streamBody.input.some((item: any) => item.type === 'function_call_output' && item.call_id === 'call_123'), true)
})

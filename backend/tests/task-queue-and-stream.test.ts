import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { Hono } from 'hono'
import { Agent } from '@mastra/core/agent'
import { createTool } from '@mastra/core/tools'
import { z } from 'zod'
import {
  buildChannelKey,
  getChannelQueueStats,
  scheduleChannelTask,
} from '../src/services/task-queue.js'
import agentRoute, {
  describeAgentToolStep,
  extractStreamErrorMessage,
  isMutationTool,
  normalizeToolKey,
} from '../src/routes/agent.js'
import { agentRegistry } from '../src/agents/index.js'
import { mastra } from '../src/mastra/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

test('scheduleChannelTask enforces per-channel concurrency cap and drains FIFO', async () => {
  const channel = buildChannelKey('video', 'volcengine', 99)
  const startedOrder: number[] = []
  let activeNow = 0
  let maxObservedActive = 0

  const resolvers: (() => void)[] = []
  const makeJob = (taskId: number) => () =>
    new Promise<void>((resolve) => {
      activeNow++
      maxObservedActive = Math.max(maxObservedActive, activeNow)
      startedOrder.push(taskId)
      resolvers.push(() => {
        activeNow--
        resolve()
      })
    })

  const r1 = scheduleChannelTask(channel, 2, 1001, makeJob(1001))
  const r2 = scheduleChannelTask(channel, 2, 1002, makeJob(1002))
  const r3 = scheduleChannelTask(channel, 2, 1003, makeJob(1003))
  const r4 = scheduleChannelTask(channel, 2, 1004, makeJob(1004))
  // Duplicate task ID should be rejected
  const dup = scheduleChannelTask(channel, 2, 1003, makeJob(1003))

  assert.equal(r1.queued, false)
  assert.equal(r2.queued, false)
  assert.equal(r3.queued, true)
  assert.equal(r4.queued, true)
  assert.equal(dup.accepted, false)

  // Allow microtasks for onStart + job invocation
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(startedOrder, [1001, 1002])
  assert.equal(maxObservedActive, 2)

  const statsMid = getChannelQueueStats()[channel]
  assert.equal(statsMid.running, 2)
  assert.equal(statsMid.queued, 2)

  // Finish first two jobs -> next two should start automatically in FIFO order
  resolvers.shift()!()
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(startedOrder, [1001, 1002, 1003])
  assert.equal(maxObservedActive, 2)

  resolvers.shift()!()
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(startedOrder, [1001, 1002, 1003, 1004])
  assert.equal(maxObservedActive, 2)

  while (resolvers.length) resolvers.shift()!()
  await new Promise(r => setTimeout(r, 20))
  assert.equal(getChannelQueueStats()[channel], undefined)
})

test('describeAgentToolStep and isMutationTool support both snake_case and camelCase tool names', () => {
  assert.equal(normalizeToolKey('saveStoryboards'), 'save_storyboards')
  assert.equal(normalizeToolKey('save_storyboards'), 'save_storyboards')
  assert.equal(describeAgentToolStep('read_episode_script'), 'reading_script')
  assert.equal(describeAgentToolStep('readEpisodeScript'), 'reading_script')
  assert.equal(describeAgentToolStep('save_storyboards'), 'saving_storyboards')
  assert.equal(describeAgentToolStep('saveStoryboards'), 'saving_storyboards')
  assert.equal(describeAgentToolStep('save_dedup_characters'), 'saving_characters')
  assert.equal(describeAgentToolStep('saveDedupCharacters'), 'saving_characters')
  assert.equal(describeAgentToolStep(null), 'working')

  assert.equal(isMutationTool('save_storyboards'), true)
  assert.equal(isMutationTool('saveStoryboards'), true)
  assert.equal(isMutationTool('update_storyboard'), true)
  assert.equal(isMutationTool('updateStoryboard'), true)
  assert.equal(isMutationTool('saveScript'), true)
  assert.equal(isMutationTool('read_storyboard_context'), false)
  assert.equal(isMutationTool('readStoryboardContext'), false)
})

test('extractStreamErrorMessage unpacks Error causes, structured objects, and redacts secrets', () => {
  const err = new Error('fetch failed', { cause: Object.assign(new Error('timeout'), { code: 'UND_ERR_HEADERS_TIMEOUT' }) })
  assert.match(extractStreamErrorMessage(err), /UND_ERR_HEADERS_TIMEOUT/)
  assert.match(extractStreamErrorMessage({ statusCode: 504, message: 'Gateway Timeout sk-secret123' }), /API error 504: Gateway Timeout \[redacted\]/)
})

test('all registered Mastra agents expose snake_case tool names matching prompts without workspace tool bloat', async () => {
  for (const [agentType, agent] of Object.entries(agentRegistry)) {
    const tools = await (agent as any).listTools()
    const keys = Object.keys(tools)
    assert.ok(keys.length > 0, `${agentType} should register domain tools`)
    for (const key of keys) {
      const toolId = (tools[key] as any)?.id
      assert.equal(key, toolId, `${agentType} tool key "${key}" should match tool.id "${toolId}"`)
      assert.doesNotMatch(key, /^mastra_workspace_|^skill/, `${agentType} should not expose unused workspace tools`)
    }
  }
  const sbTools = Object.keys(await (agentRegistry.storyboard_breaker as any).listTools())
  assert.deepEqual(sbTools.sort(), ['read_storyboard_context', 'save_storyboards', 'update_storyboard'])
})

test('POST /agent/:type/stream emits refreshHint on save_storyboards, propagates fullStream errors with partialSaved, and disables p-retry', async () => {
  let doStreamCalls = 0
  let sentTools: string[] = []
  const saveTool = createTool({
    id: 'save_storyboards',
    description: 'mock save',
    inputSchema: z.object({ storyboards: z.array(z.object({ shot_number: z.number() })) }),
    execute: async ({ storyboards }) => ({ count: storyboards.length }),
  })

  const mockModel = {
    specificationVersion: 'v3',
    provider: 'google.generative-ai',
    modelId: 'gemini-3.5-flash',
    supportedUrls: {},
    async doStream(opts: any) {
      doStreamCalls++
      sentTools = (opts.tools || []).map((t: any) => t.name)
      if (doStreamCalls === 1) {
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: 'tool-call',
                toolCallId: 'tc_batch_1',
                toolName: 'save_storyboards',
                input: JSON.stringify({ storyboards: [{ shot_number: 1 }, { shot_number: 2 }] }),
              })
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'STOP' },
                usage: { inputTokens: { total: 100 }, outputTokens: { total: 50 } },
              })
              controller.close()
            },
          }),
        }
      }
      throw new Error('Upstream Gemini timeout after 90000ms')
    },
    async doGenerate() { throw new Error('unused') },
  }

  const fakeAgent = new Agent({
    id: 'storyboard_breaker',
    name: '分镜拆解',
    instructions: 'test',
    model: mockModel as any,
    tools: { save_storyboards: saveTool },
  })

  const origGetAgent = mastra.getAgent.bind(mastra)
  ;(mastra as any).getAgent = (name: string) => (name === 'storyboard_breaker' ? fakeAgent : origGetAgent(name as any))
  try {
    const app = new Hono()
    app.route('/api/v1/agent', agentRoute)
    const res = await app.request('/api/v1/agent/storyboard_breaker/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ drama_id: 1, episode_id: 1, message: 'split' }),
    })
    assert.equal(res.status, 200)
    const raw = await res.text()
    const events = raw
      .split('\n\n')
      .map(block => block.trim())
      .filter(Boolean)
      .map((block) => {
        let event = 'message'
        let data = ''
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) data += line.slice(5).trim()
        }
        return { event, data: data ? JSON.parse(data) : null }
      })

    assert.deepEqual(sentTools, ['save_storyboards'])
    // Step 1 succeeded + Step 2 failed once (maxRetries=0 => total 2 calls, NOT 4!)
    assert.equal(doStreamCalls, 2)

    const toolCallEvt = events.find(e => e.event === 'tool-call')
    assert.equal(toolCallEvt?.data?.step, 'saving_storyboards')
    assert.equal(toolCallEvt?.data?.shotCount, 2)

    const toolResultEvt = events.find(e => e.event === 'tool-result')
    assert.equal(toolResultEvt?.data?.refreshHint, true)

    const errorEvt = events.find(e => e.event === 'error')
    assert.ok(errorEvt, 'stream must emit error event when Mastra fullStream yields an error chunk')
    assert.equal(errorEvt?.data?.partialSaved, true)
    assert.equal(errorEvt?.data?.savedBatches, 1)
    assert.match(String(errorEvt?.data?.message || ''), /timeout/i)
    assert.equal(events.some(e => e.event === 'done'), false, 'must not emit done after a stream error')
  } finally {
    ;(mastra as any).getAgent = origGetAgent
  }
})

test('storyboard prompt and skill files consistently enforce small batches without conflicting one-shot instruction', () => {
  const skillDir = path.resolve(__dirname, '../workspace/skills/storyboard-breaker')
  const promptDir = path.resolve(__dirname, '../workspace/prompts')
  for (const file of ['SKILL.md', 'SKILL.en.md', 'SKILL.ja.md', 'SKILL.ko.md']) {
    const content = fs.readFileSync(path.join(skillDir, file), 'utf8')
    assert.doesNotMatch(content, /一次性保存|save them in one go|一括保存|한 번에 저장/, `${file} must not contradict batched saving`)
    assert.match(content, /4/, `${file} should specify max 4 segments per batch`)
  }
  for (const file of ['storyboard_breaker.md', 'storyboard_breaker.en.md', 'storyboard_breaker.ja.md', 'storyboard_breaker.ko.md']) {
    const content = fs.readFileSync(path.join(promptDir, file), 'utf8')
    assert.match(content, /4/, `${file} should specify max 4 segments per batch`)
  }
})

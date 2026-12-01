import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildChannelKey,
  getChannelQueueStats,
  scheduleChannelTask,
} from '../src/services/task-queue.js'
import { describeAgentToolStep } from '../src/routes/agent.js'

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

test('describeAgentToolStep maps Mastra tool names to semantic progress stages', () => {
  assert.equal(describeAgentToolStep('read_episode_script'), 'reading_script')
  assert.equal(describeAgentToolStep('save_storyboards'), 'saving_storyboards')
  assert.equal(describeAgentToolStep('save_dedup_characters'), 'saving_characters')
  assert.equal(describeAgentToolStep(null), 'working')
})

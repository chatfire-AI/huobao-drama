import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const updaterSrc = readFileSync(new URL('../src/updater.ts', import.meta.url), 'utf8')

test('macOS updater uses original-fs to avoid Electron asar ENOTDIR on rmSync/renameSync', () => {
  assert.match(updaterSrc, /req\('original-fs'\)/)
  assert.doesNotMatch(updaterSrc, /\bfs\.rmSync\(/)
  assert.doesNotMatch(updaterSrc, /\bfs\.renameSync\(/)
  assert.match(updaterSrc, /rawFs\.rmSync\(oldBundle/)
  assert.match(updaterSrc, /rawFs\.renameSync\(bundle,\s*oldBundle\)/)
  assert.match(updaterSrc, /rawFs\.renameSync\(newApp,\s*bundle\)/)
})

test('macOS updater guards finally cleanup and handles EXDEV cross-volume apply', () => {
  assert.match(updaterSrc, /finally\s*\{[\s\S]*try\s*\{\s*rawFs\.rmSync\(tmpExtract/)
  assert.match(updaterSrc, /code !== 'EXDEV'/)
  assert.match(updaterSrc, /execFile\('ditto'/)
})

import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const settingsPage = readFileSync(new URL('../app/pages/settings.vue', import.meta.url), 'utf8')

function evalObjectLiteral(marker) {
  const start = settingsPage.indexOf(marker)
  assert.notEqual(start, -1, `missing marker: ${marker}`)
  const openBrace = settingsPage.indexOf('{', start)
  let depth = 0
  for (let i = openBrace; i < settingsPage.length; i++) {
    const ch = settingsPage[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        return new Function(`return (${settingsPage.slice(openBrace, i + 1)})`)()
      }
    }
  }
  throw new Error(`unterminated block for ${marker}`)
}

function evalQuickConfigs() {
  const start = settingsPage.indexOf('const huobaoQuickConfigs = computed(() => {')
  assert.notEqual(start, -1, 'missing huobaoQuickConfigs')
  const returnIdx = settingsPage.indexOf('return [', start)
  assert.notEqual(returnIdx, -1, 'missing return array in huobaoQuickConfigs')
  const openBracket = settingsPage.indexOf('[', returnIdx)
  let depth = 0
  for (let i = openBracket; i < settingsPage.length; i++) {
    const ch = settingsPage[i]
    if (ch === '[') depth++
    else if (ch === ']') {
      depth--
      if (depth === 0) {
        const base = 'https://api.firemux.com'
        return new Function('base', `return (${settingsPage.slice(openBracket, i + 1)})`)(base)
      }
    }
  }
  throw new Error('unterminated huobaoQuickConfigs array')
}

test('Huobao quick config defaults match deepseek-flash, gpt-image-2.5-flare, MiniMax-H3', () => {
  const configs = evalQuickConfigs()

  const topByType = (type) =>
    configs
      .filter((c) => c.service_type === type)
      .sort((a, b) => (b.priority || 0) - (a.priority || 0))[0]

  const topText = topByType('text')
  assert.equal(topText.provider, 'openai')
  assert.equal(topText.model[0], 'deepseek-flash')

  const topImage = topByType('image')
  assert.equal(topImage.provider, 'openai')
  assert.equal(topImage.model[0], 'gpt-image-2.5-flare')

  const topVideo = topByType('video')
  assert.equal(topVideo.provider, 'minimax')
  assert.equal(topVideo.model[0], 'MiniMax-H3')

  // Same order in array so the quick-catalog UI highlights the actual highest-priority default
  for (const type of ['text', 'image', 'video']) {
    const list = configs.filter((c) => c.service_type === type)
    assert.equal(list[0], topByType(type), `${type} quick configs should list highest-priority first`)
  }
})

test('provider presets default first provider and model to deepseek-flash, gpt-image-2.5-flare, MiniMax-H3', () => {
  const presets = evalObjectLiteral('const providerPresets = {')

  const [firstTextProvider, firstTextPreset] = Object.entries(presets.text)[0]
  assert.equal(firstTextProvider, 'openai')
  assert.equal(firstTextPreset.models[0], 'deepseek-flash')

  const [firstImageProvider, firstImagePreset] = Object.entries(presets.image)[0]
  assert.equal(firstImageProvider, 'openai')
  assert.equal(firstImagePreset.models[0], 'gpt-image-2.5-flare')

  const [firstVideoProvider, firstVideoPreset] = Object.entries(presets.video)[0]
  assert.equal(firstVideoProvider, 'minimax')
  assert.equal(firstVideoPreset.models[0], 'MiniMax-H3')
})

import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const read = (relPath) => readFileSync(new URL(relPath, import.meta.url), 'utf8')

test('useAgent streams SSE progress with cancellation support and chat fallback', () => {
  const useAgent = read('../app/composables/useAgent.ts')
  assert.match(useAgent, /\/api\/v1\/agent\/\$\{type\}\/stream/)
  assert.match(useAgent, /new AbortController\(\)/)
  assert.match(useAgent, /stepLabel/)
  assert.match(useAgent, /\/agent\/\$\{type\}\/chat/)
})

test('settings page uses redacted API key fields and mounts StorageGcCard & MediaRelayCard', () => {
  const settings = read('../app/pages/settings.vue')
  assert.match(settings, /c\.has_api_key/)
  assert.match(settings, /c\.api_key_masked/)
  assert.match(settings, /<StorageGcCard/)
  assert.match(settings, /<MediaRelayCard/)
})

test('episode studio decomposes into modular subcomponents and integrates snapshots & export tools', () => {
  const episode = read('../app/views/drama/episode.vue')
  const exportPanel = read('../app/components/episode/StageExportPanel.vue')
  const useApi = read('../app/composables/useApi.ts')

  assert.match(episode, /<StudioTopbar/)
  assert.match(episode, /<StudioSidebar/)
  assert.match(episode, /<StageScriptPanel/)
  assert.match(episode, /<StageExportPanel/)
  assert.match(episode, /<EpisodeTaskDrawer/)
  assert.match(episode, /<EpisodeAssetDetailModal/)
  assert.match(episode, /<EpisodeDialogs/)
  assert.match(episode, /<EpisodeSnapshotModal/)
  assert.match(exportPanel, /<EpisodeExportTools/)
  assert.match(useApi, /jianying-draft/)
  assert.match(useApi, /\/subtitles\?/)
  assert.match(useApi, /\/snapshots/)
  assert.match(useApi, /\/storage\/relay/)
})

test('app root mounts AuthLockOverlay for optional server access protection', () => {
  const appVue = read('../app/app.vue')
  assert.match(appVue, /<AuthLockOverlay/)
})

test('character styling cards integrate across asset modal, storyboard shot selector, API client, and all 4 locales', () => {
  const episode = read('../app/views/drama/episode.vue')
  const assetModal = read('../app/components/episode/EpisodeAssetDetailModal.vue')
  const useApi = read('../app/composables/useApi.ts')

  assert.match(assetModal, /char-styling-tabs/)
  assert.match(assetModal, /char-anchor-banner/)
  assert.match(episode, /storyboard-styling-select/)
  assert.match(episode, /changeShotCharacterStyling/)
  assert.match(episode, /resolveCharacterForStoryboard/)
  assert.match(useApi, /\/characters\/\$\{charId\}\/stylings/)

  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const parsed = JSON.parse(read(`../app/locales/${lang}.json`))
    assert.ok(parsed?.episode?.styling?.defaultTab, `${lang}.json should define episode.styling.defaultTab`)
    assert.ok(parsed?.episode?.styling?.anchorReady, `${lang}.json should define episode.styling.anchorReady`)
  }
})

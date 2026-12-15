import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const read = (relPath) => readFileSync(new URL(relPath, import.meta.url), 'utf8')

test('useAgent streams SSE progress with cancellation, interruption detection, partial-save refresh, and chat fallback', () => {
  const useAgent = read('../app/composables/useAgent.ts')
  const episode = read('../app/views/drama/episode.vue')
  assert.match(useAgent, /\/api\/v1\/agent\/\$\{type\}\/stream/)
  assert.match(useAgent, /new AbortController\(\)/)
  assert.match(useAgent, /stepLabel/)
  assert.match(useAgent, /\/agent\/\$\{type\}\/chat/)
  assert.match(useAgent, /if \(!finishedOk\)/)
  assert.match(useAgent, /partialSaved/)
  assert.match(useAgent, /await Promise\.resolve\(onProgressRefresh\(\)\)/)
  assert.match(episode, /let refreshSeq = 0/)
  assert.match(episode, /if \(seq !== refreshSeq\) return/)

  for (const lang of ['zh', 'en', 'ja', 'ko']) {
    const parsed = JSON.parse(read(`../app/locales/${lang}.json`))
    assert.ok(parsed?.composables?.agent?.streamInterrupted, `${lang}.json should define composables.agent.streamInterrupted`)
    assert.ok(parsed?.composables?.agent?.partialSavedError, `${lang}.json should define composables.agent.partialSavedError`)
  }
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

test('StudioTopbar renders text model selector alongside video model and resolution on Step 3 (videos)', () => {
  const topbar = read('../app/components/episode/StudioTopbar.vue')
  const videosBlock = topbar.match(/activeStage === 'videos'[\s\S]*?<\/template>/)?.[0] || ''
  assert.ok(videosBlock, 'StudioTopbar should have a Step 3 (videos) block')
  assert.match(videosBlock, /:model-value="chatModel"/)
  assert.match(videosBlock, /@update:model-value="\$emit\('update:chatModel', \$event\)"/)
  assert.match(videosBlock, /:model-value="videoModel"/)
  assert.match(videosBlock, /:model-value="episodeResolution"/)
})

test('P0/P1 frontend fixes: language cancel resolves false, no readonly editLang write, timer cleanup, single config load, and derived shot history', () => {
  const unifiedLang = read('../app/composables/useUnifiedLanguage.ts')
  assert.match(unifiedLang, /onConfirm:\s*\(\)\s*=>\s*finish\(true\)/)
  assert.match(unifiedLang, /onCancel:\s*\(\)\s*=>\s*finish\(false\)/)
  assert.doesNotMatch(unifiedLang, /setInterval/)

  const settings = read('../app/pages/settings.vue')
  assert.doesNotMatch(settings, /editLang\.value\s*=/)

  const episode = read('../app/views/drama/episode.vue')
  assert.match(episode, /onUnmounted\(\(\) => \{/)
  assert.match(episode, /stopGenTasksPolling\(\)/)
  assert.match(episode, /stopMergePolling\(\)/)
  assert.match(episode, /const all = \(await aiConfigAPI\.list\(\)\) \|\| \[\]/)
  assert.doesNotMatch(episode, /aiConfigAPI\.list\('image'\)/)
  assert.match(episode, /const sbVideoHistory = computed\(/)
  assert.doesNotMatch(episode, /async function loadSbVideoHistory/)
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

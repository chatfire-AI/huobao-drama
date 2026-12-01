<template>
  <!-- 图片大图预览 -->
  <div v-if="imageViewer.open && imageViewer.src" class="overlay image-viewer-overlay" @click.self="$emit('closeImage')">
    <div class="dialog image-viewer-dialog">
      <div class="image-viewer-head">
        <div class="image-viewer-title">{{ imageViewer.title || t('episode.viewer.imagePreview') }}</div>
        <button class="btn btn-ghost btn-icon" @click="$emit('closeImage')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="image-viewer-body">
        <img :src="imageViewer.src" :alt="imageViewer.title || t('episode.viewer.imagePreview')" class="image-viewer-img" />
      </div>
    </div>
  </div>

  <!-- 单个分镜视频预览 -->
  <div v-if="previewShot" class="overlay image-viewer-overlay" @click.self="$emit('closeShotPreview')">
    <div class="dialog image-viewer-dialog merge-viewer-dialog">
      <div class="image-viewer-head">
        <div class="image-viewer-title">{{ t('episode.export.shotPreview', { n: shotNumber }) }}</div>
        <span v-if="previewShot.duration" class="dim" style="font-size:11px">{{ previewShot.duration }}s</span>
        <a :href="'/' + shotVideoUrl" download class="btn btn-sm" style="margin-left:auto">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          {{ t('common.download') }}
        </a>
        <button class="btn btn-ghost btn-icon" @click="$emit('closeShotPreview')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="merge-viewer-body">
        <video
          :key="previewShot.id"
          :src="'/' + shotVideoUrl"
          controls
          autoplay
          playsinline
          class="merge-viewer-video"
        />
      </div>
    </div>
  </div>

  <!-- 整集成片播放预览 -->
  <div v-if="activeMerge" class="overlay image-viewer-overlay" @click.self="$emit('closeMergePreview')">
    <div class="dialog image-viewer-dialog merge-viewer-dialog">
      <div class="image-viewer-head">
        <div class="image-viewer-title">{{ t('episode.viewer.filmPreview') }}</div>
        <span class="dim" style="font-size:11px">{{ formatHistoryTime(activeMerge.created_at) }}<template v-if="activeMerge.duration"> · {{ activeMerge.duration }}s</template></span>
        <a :href="'/' + activeMerge.merged_url" download class="btn btn-sm" style="margin-left:auto">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          {{ t('episode.viewer.downloadFilm') }}
        </a>
        <button class="btn btn-ghost btn-icon" @click="$emit('closeMergePreview')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="merge-viewer-body">
        <video
          :key="activeMerge.id"
          :src="'/' + activeMerge.merged_url"
          controls
          autoplay
          playsinline
          class="merge-viewer-video"
        />
      </div>
    </div>
  </div>

  <!-- 手动新建角色/场景/道具弹窗 -->
  <div v-if="assetCreate.open" class="overlay" @click.self="$emit('closeAssetCreate')">
    <div class="dialog asset-create-dialog">
      <header class="dialog-head">
        <h2 class="dialog-title">{{ t('episode.create.title', { type: assetCreateTypeLabel }) }}</h2>
        <button class="btn btn-ghost btn-icon" @click="$emit('closeAssetCreate')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </header>
      <div class="dialog-body asset-create-body">
        <template v-if="assetCreate.type === 'character'">
          <label class="field"><span class="field-label">{{ t('episode.create.name') }}</span><input v-model="assetCreateDraft.name" class="input" :placeholder="t('episode.create.namePlaceholderChar')" /></label>
          <label class="field"><span class="field-label">{{ t('episode.create.roleField') }}</span><input v-model="assetCreateDraft.role" class="input" :placeholder="t('episode.create.rolePlaceholder')" /></label>
          <label class="field"><span class="field-label">{{ t('episode.asset.appearanceField') }}</span><textarea v-model="assetCreateDraft.appearance" class="textarea" rows="3" :placeholder="t('episode.create.appearancePlaceholder')" /></label>
          <label class="field"><span class="field-label">{{ t('episode.asset.stylingField') }}</span><textarea v-model="assetCreateDraft.styling" class="textarea" rows="2" :placeholder="t('episode.create.stylingPlaceholder')" /></label>
        </template>
        <template v-else-if="assetCreate.type === 'scene'">
          <label class="field"><span class="field-label">{{ t('episode.create.location') }}</span><input v-model="assetCreateDraft.location" class="input" :placeholder="t('episode.create.locationPlaceholder')" /></label>
          <label class="field"><span class="field-label">{{ t('episode.create.time') }}</span><input v-model="assetCreateDraft.time" class="input" :placeholder="t('episode.create.timePlaceholder')" /></label>
          <label class="field"><span class="field-label">{{ t('episode.asset.sceneDescField') }}</span><textarea v-model="assetCreateDraft.prompt" class="textarea" rows="3" :placeholder="t('episode.create.sceneDescPlaceholder')" /></label>
          <label class="field"><span class="field-label">{{ t('episode.asset.sceneLightField') }}</span><textarea v-model="assetCreateDraft.lighting" class="textarea" rows="2" :placeholder="t('episode.create.lightPlaceholder')" /></label>
        </template>
        <template v-else>
          <label class="field"><span class="field-label">{{ t('episode.create.name') }}</span><input v-model="assetCreateDraft.name" class="input" :placeholder="t('episode.create.namePlaceholderProp')" /></label>
          <label class="field"><span class="field-label">{{ t('episode.create.typeField') }}</span><input v-model="assetCreateDraft.type" class="input" :placeholder="t('episode.create.typePlaceholder')" /></label>
          <label class="field"><span class="field-label">{{ t('episode.asset.appearanceOfObject') }}</span><textarea v-model="assetCreateDraft.description" class="textarea" rows="3" :placeholder="t('episode.create.appearanceOnlyPlaceholder')" /></label>
        </template>
      </div>
      <footer class="dialog-foot">
        <button class="btn" @click="$emit('closeAssetCreate')">{{ t('common.cancel') }}</button>
        <button class="btn btn-primary" :disabled="assetCreate.saving" @click="$emit('saveAssetCreate')">
          <Loader2 v-if="assetCreate.saving" :size="12" class="animate-spin" />
          {{ t('common.add') }}
        </button>
      </footer>
    </div>
  </div>

  <!-- 批量生成视频前确认弹窗 -->
  <div v-if="batchVideoConfirm.open" class="overlay" @click.self="$emit('closeBatchConfirm')">
    <div class="dialog batch-video-dialog">
      <header class="dialog-head">
        <h2 class="dialog-title">{{ t('episode.vid.confirmTitle') }}</h2>
        <button class="btn btn-ghost btn-icon" @click="$emit('closeBatchConfirm')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </header>
      <div class="dialog-body batch-video-body">
        <div class="batch-video-row"><span>{{ t('episode.vid.confirmShots') }}</span><strong>{{ t('episode.vid.confirmShotsValue', { n: batchVideoConfirm.targets.length }) }}</strong></div>
        <div class="batch-video-row"><span>{{ t('episode.vid.confirmTotal') }}</span><strong>{{ t('episode.vid.confirmApprox', { n: batchVideoTotalDuration }) }}</strong></div>
        <div class="batch-video-row"><span>{{ t('episode.vid.confirmModel') }}</span><strong>{{ effectiveVideoModelLabel || t('episode.vid.defaultModel') }}</strong></div>
        <div class="batch-video-row"><span>{{ t('episode.vid.confirmResolution') }}</span><strong>{{ episodeResolutionLabel }}</strong></div>
        <div v-if="batchVideoEstimate" class="batch-video-row">
          <span>Firemux 预估费用</span>
          <strong class="mono" style="color:var(--accent-text, var(--accent))">{{ batchVideoEstimate.label }}</strong>
        </div>
        <p class="batch-video-note">{{ t('episode.vid.confirmNote') }}</p>
      </div>
      <footer class="dialog-foot">
        <button class="btn" @click="$emit('closeBatchConfirm')">{{ t('common.cancel') }}</button>
        <button class="btn btn-primary" @click="$emit('confirmBatchVideos')">{{ t('episode.vid.confirmStart', { n: batchVideoConfirm.targets.length }) }}</button>
      </footer>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  imageViewer: { open: boolean; src: string; title: string }
  previewShot: any
  shotNumber: number
  activeMerge: any
  assetCreate: { open: boolean; type: string; saving: boolean }
  assetCreateDraft: Record<string, any>
  assetCreateTypeLabel: string
  batchVideoConfirm: { open: boolean; targets: any[] }
  batchVideoTotalDuration: number
  batchVideoEstimate?: { usd: number; cny: number; label: string; breakdown: string } | null
  effectiveVideoModelLabel: string
  episodeResolutionLabel: string
  formatHistoryTime: (iso: string) => string
}>()

defineEmits<{
  (e: 'closeImage'): void
  (e: 'closeShotPreview'): void
  (e: 'closeMergePreview'): void
  (e: 'closeAssetCreate'): void
  (e: 'saveAssetCreate'): void
  (e: 'closeBatchConfirm'): void
  (e: 'confirmBatchVideos'): void
}>()

const { t } = useI18n()

const shotVideoUrl = computed(() => {
  const s = props.previewShot
  return s?.video_url || s?.videoUrl || s?.composed_video_url || s?.composedVideoUrl || ''
})
</script>

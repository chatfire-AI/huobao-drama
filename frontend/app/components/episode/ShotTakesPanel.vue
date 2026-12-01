<template>
  <section class="ws-card ws-takes-card">
    <header class="nle-inspector-tabs ws-takes-head">
      <div class="nle-card-heading">
        <span class="video-inspector-label">{{ isZh ? '生成版本' : 'Takes' }}</span>
        <span class="tag mono">{{ displayTakes.length }}</span>
      </div>
      <span class="ws-takes-spec-pill mono">{{ aspectRatio }} · {{ resolutionShort }}</span>
    </header>

    <div class="ws-takes-body">
      <!-- Active Failed Task Diagnostic Bar -->
      <div v-if="shotState === 'failed' && failMessage" class="ws-take-fail-bar">
        <span class="ws-take-fail-text truncate" :title="failMessage">{{ failMessage }}</span>
        <div class="ws-take-fail-actions">
          <button v-if="canRecover" type="button" class="ws-take-use-btn" @click="emit('recover')">
            {{ isZh ? '恢复' : 'Recover' }}
          </button>
          <button type="button" class="ws-take-ghost-btn" @click="emit('copy-diagnostics')">
            {{ isZh ? '诊断' : 'Diag' }}
          </button>
        </div>
      </div>

      <!-- Compact Horizontal Takes Strip -->
      <div v-if="displayTakes.length" class="ws-takes-strip">
        <div
          v-for="(h, hi) in displayTakes"
          :key="h.id"
          :class="['ws-take-tile', {
            current: isMainTake(h),
            viewing: !!previewVideoUrl && previewVideoUrl === takePath(h),
          }]"
          role="button"
          tabindex="0"
          :title="formatHistoryTime(takeCreatedAt(h)) || (isZh ? '当前成片' : 'Main clip')"
          @click="emit('preview-take', h)"
          @keydown.enter.prevent="emit('preview-take', h)"
        >
          <div class="ws-take-tile-poster">
            <img
              v-if="posterOf(videoSrc(takePath(h)))"
              :src="posterOf(videoSrc(takePath(h)))"
              alt=""
              loading="lazy"
              @error="$event.target.style.display = 'none'"
            />
            <video
              v-else
              :src="videoSrc(takePath(h))"
              preload="metadata"
              muted
              playsinline
              tabindex="-1"
            />
            <span class="ws-take-ver mono">v{{ displayTakes.length - hi }}</span>
            <span v-if="isMainTake(h)" class="ws-take-badge is-current">
              {{ isZh ? '当前' : 'Main' }}
            </span>
            <span v-else-if="previewVideoUrl && previewVideoUrl === takePath(h)" class="ws-take-badge is-viewing">
              {{ isZh ? '预览' : 'View' }}
            </span>
            <button
              v-if="!isMainTake(h) && !h.isSyntheticMain"
              type="button"
              class="ws-take-del-btn"
              :title="t('episode.vid.deleteRecord')"
              @click.stop="emit('delete-take', h)"
            >
              <X :size="10" />
            </button>
          </div>

          <div class="ws-take-tile-meta">
            <span class="ws-take-time mono">{{ shortTime(takeCreatedAt(h)) || (isZh ? '主成片' : 'Main') }}</span>
            <button
              v-if="!isMainTake(h) && !h.isSyntheticMain"
              type="button"
              class="ws-take-use-btn"
              @click.stop="emit('use-take', h)"
            >
              {{ isZh ? '选用' : 'Use' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Compact Single-Line Empty State -->
      <div v-else class="ws-takes-empty-row">
        <Film :size="14" :stroke-width="1.6" />
        <span>{{ isZh ? '暂无生成版本 · 生成后可在此对比切换成片' : 'No takes yet · Generated clips appear here' }}</span>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Film, X } from 'lucide-vue-next'
import { posterOf } from '~/composables/useMedia'

const props = defineProps({
  shot: { type: Object, default: null },
  takes: { type: Array, default: () => [] },
  currentVideoUrl: { type: String, default: '' },
  previewVideoUrl: { type: String, default: '' },
  shotState: { type: String, default: 'todo' },
  failMessage: { type: String, default: '' },
  canRecover: { type: Boolean, default: false },
  aspectRatio: { type: String, default: '16:9' },
  resolutionShort: { type: String, default: '720P' },
  formatHistoryTime: { type: Function, default: () => '' },
})

const emit = defineEmits([
  'preview-take',
  'use-take',
  'delete-take',
  'recover',
  'copy-diagnostics',
])

const { t, locale } = useI18n()
const isZh = computed(() => locale.value.startsWith('zh'))

function takePath(t) {
  return t?.local_path || t?.localPath || t?.result_url || t?.resultUrl || ''
}
function takeCreatedAt(t) {
  return t?.created_at || t?.createdAt || ''
}
function shortTime(iso) {
  const full = props.formatHistoryTime(iso)
  if (!full) return ''
  // "12-01 13:28" -> "13:28" keeps compact tile tidy while full time stays in tooltip
  const parts = full.split(' ')
  return parts.length > 1 ? parts[1] : full
}
function videoSrc(value) {
  if (!value) return ''
  return /^https?:\/\//i.test(value) ? value : '/' + value.replace(/^\/+/, '')
}
function isMainTake(t) {
  const p = takePath(t)
  return !!p && p === props.currentVideoUrl
}

const displayTakes = computed(() => {
  const list = Array.isArray(props.takes) ? [...props.takes] : []
  const cur = (props.currentVideoUrl || '').trim()
  if (cur && !list.some(item => takePath(item) === cur)) {
    list.unshift({
      id: `current-main-${props.shot?.id || 0}`,
      isSyntheticMain: true,
      local_path: cur,
      created_at: props.shot?.updated_at || props.shot?.updatedAt || '',
    })
  }
  return list
})
</script>

<template>
  <div v-if="open" class="task-drawer-overlay" @click.self="$emit('close')">
    <aside class="task-drawer" role="dialog" aria-modal="true" :aria-label="t('episode.tasks.title')">
      <header class="task-drawer-head">
        <div>
          <div class="video-task-title">{{ t('episode.tasks.title') }}</div>
          <div class="video-task-meta">{{ t('episode.tasks.meta', { n: rows.length }) }}</div>
        </div>
        <div class="task-drawer-head-actions">
          <button class="btn btn-sm" @click="$emit('refresh')">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
            {{ t('common.refresh') }}
          </button>
          <button class="btn btn-ghost btn-icon" @click="$emit('close')"><X :size="14" /></button>
        </div>
      </header>
      <div class="video-task-metrics task-drawer-metrics">
        <span class="video-task-metric is-pending">{{ t('episode.vid.metricPending', { n: activeCount }) }}</span>
        <span class="video-task-metric is-done">{{ t('episode.vid.metricDone', { n: doneCount }) }}</span>
        <span class="video-task-metric is-failed">{{ t('episode.vid.metricFailed', { n: failedCount }) }}</span>
        <span
          v-if="firemuxCostSummary && firemuxCostSummary.total_usd > 0"
          class="video-task-metric is-cost mono"
          :title="`Firemux (${firemuxCostSummary.task_count} tasks)`"
        >
          Firemux {{ formatCostPair(firemuxCostSummary.total_usd, firemuxCostSummary.total_cny) }}
        </span>
      </div>
      <div v-if="!rows.length" class="step-empty task-drawer-empty">
        <div class="empty-visual">
          <ListTodo :size="32" />
        </div>
        <div class="empty-title">{{ t('episode.tasks.emptyTitle') }}</div>
        <div class="empty-desc">{{ t('episode.tasks.emptyDesc') }}</div>
      </div>
      <div v-else class="video-task-table task-drawer-body">
        <div
          v-for="row in rows"
          :key="row.key"
          :class="['video-task-row', 'gen-task-row', 'is-' + stateClass(row.status)]"
        >
          <div class="video-task-preview">
            <video
              v-if="row.previewUrl && (row.kind === 'video' || row.kind === 'merge')"
              :src="previewSrc(row.previewUrl)"
              :poster="posterOf(previewSrc(row.previewUrl)) || undefined"
              controls
              preload="none"
              playsinline
            />
            <img
              v-else-if="row.previewUrl"
              :src="thumbOf(previewSrc(row.previewUrl))"
              :alt="row.targetLabel"
              loading="lazy"
              @error="thumbFallback($event, previewSrc(row.previewUrl))"
              @click="$emit('openImage', previewSrc(row.previewUrl), row.targetLabel)"
            />
            <div v-else class="video-task-empty">
              <Loader2 v-if="stateClass(row.status) === 'pending'" :size="18" class="animate-spin" />
              <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>
            </div>
            <span class="video-task-index">{{ kindLabel(row.kind) }}</span>
          </div>
          <div class="video-task-main">
            <div class="video-task-line">
              <strong class="video-task-name truncate">{{ row.targetLabel }}</strong>
            </div>
            <div class="video-task-meta-line">
              <span class="video-task-loc truncate">{{ row.provider }}{{ row.model ? ' · ' + row.model : '' }}</span>
              <template v-if="taskDuration(row)">
                <span class="video-task-sep">·</span>
                <span>{{ t('episode.tasks.duration', { dur: taskDuration(row) }) }}</span>
              </template>
              <template v-if="row.cost && typeof row.cost.cost_usd === 'number' && row.status !== 'failed'">
                <span class="video-task-sep">·</span>
                <span class="mono" style="color:var(--accent-text, var(--accent));font-weight:550" :title="row.cost.breakdown || ''">
                  {{ row.cost.estimated ? '~' : '' }}{{ formatCostPair(row.cost.cost_usd, row.cost.cost_cny, row.cost.exchange_rate) }}
                </span>
              </template>
              <span class="video-task-sep">·</span>
              <span>#{{ row.id }}</span>
            </div>
            <div v-if="row.errorMsg" class="video-task-error">
              <div class="video-task-error-summary">
                {{ errorInfo(row).summary }}
              </div>
              <div v-if="row.stage || errorInfo(row).code || row.errorCode" class="video-task-error-tags">
                <span v-if="stageLabel(row.stage)" class="video-task-err-tag">{{ stageLabel(row.stage) }}</span>
                <span v-if="errorInfo(row).code" class="video-task-err-tag mono">{{ errorInfo(row).code }}</span>
                <span v-if="row.errorCode && row.errorCode !== errorInfo(row).code" class="video-task-err-tag mono">{{ row.errorCode }}</span>
              </div>
              <div v-if="errorInfo(row).detail && errorInfo(row).detail !== errorInfo(row).summary" class="video-task-error-detail mono">
                {{ errorInfo(row).detail }}
              </div>
              <div v-if="errorInfo(row).hint" class="video-task-error-hint">
                {{ errorInfo(row).hint }}
              </div>
              <div v-if="row.kind === 'video' || row.kind === 'image'" class="video-task-error-actions">
                <button v-if="row.recoverable" class="btn btn-sm btn-primary" @click.stop="$emit('recover', row.id, row.storyboardId)">{{ t('episode.recovery.restore') }}</button>
                <button class="btn btn-sm" @click.stop="$emit('diagnostics', row.id)">{{ t('episode.recovery.diagnostics') }}</button>
              </div>
            </div>
          </div>
          <span :class="['video-task-status', 'is-' + stateClass(row.status)]">
            <span :class="['dot', stateClass(row.status) === 'done' && 'ok', stateClass(row.status) === 'pending' && 'pending']" />
            {{ statusLabel(row.status) }}
          </span>
        </div>
      </div>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { ListTodo, Loader2, X } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { posterOf, thumbFallback, thumbOf } from '~/composables/useMedia'
import { formatCostPair } from '~/composables/useFiremuxPricing'
import { parseErrorDetail } from '~/composables/useToast'

defineProps<{
  open: boolean
  rows: any[]
  activeCount: number
  doneCount: number
  failedCount: number
  firemuxCostSummary?: { total_usd: number; total_cny: number; image_usd: number; video_usd: number; task_count: number } | null
}>()

defineEmits<{
  (e: 'close'): void
  (e: 'refresh'): void
  (e: 'openImage', src: string, title: string): void
  (e: 'recover', taskId: number, storyboardId?: number): void
  (e: 'diagnostics', taskId: number): void
}>()

const { t, locale } = useI18n()

function stateClass(status: string) {
  if (status === 'completed') return 'done'
  if (status === 'failed') return 'failed'
  return 'pending'
}

function statusLabel(status: string) {
  if (status === 'completed') return t('episode.status.done')
  if (status === 'failed') return t('episode.status.failed')
  return t('episode.status.generating')
}

function kindLabel(kind: string) {
  return kind === 'image'
    ? t('common.serviceType.image')
    : kind === 'video'
      ? t('common.serviceType.video')
      : t('episode.tasks.mergeKind')
}

function stageLabel(stage?: string) {
  if (!stage) return ''
  const zh = locale.value.startsWith('zh')
  const map: Record<string, string> = zh
    ? { queued: '排队阶段', submitting: '提交阶段', polling: '上游生成阶段', transferring: '下载落盘阶段' }
    : { queued: 'Queued', submitting: 'Submitting', polling: 'Upstream Polling', transferring: 'Downloading' }
  return map[stage] || stage
}

function errorInfo(row: any) {
  return parseErrorDetail(row?.errorMsg || '')
}

function previewSrc(url: string) {
  if (!url) return ''
  return /^https?:\/\//.test(url) ? url : '/' + url
}

function taskDuration(row: any) {
  if (!row.createdAt || !row.completedAt) return ''
  const ms = new Date(row.completedAt).getTime() - new Date(row.createdAt).getTime()
  if (!Number.isFinite(ms) || ms < 0) return ''
  return ms >= 60000 ? `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s` : `${Math.round(ms / 1000)}s`
}
</script>

<template>
  <!-- Left Studio Workflow Sidebar (4-Step Vertical Pipeline Rail) -->
  <aside :class="['sidebar studio-left-rail', { collapsed }]" aria-label="Creation Workflow">
    <!-- Top Progress Header -->
    <div class="rail-header">
      <template v-if="!collapsed">
        <div class="rail-header-row">
          <span class="rail-heading">{{ t('episode.stage.workbench') }}</span>
          <span class="rail-progress-pill mono">{{ completedCount }}/{{ totalCount }}</span>
        </div>
        <div class="rail-progress-track" aria-hidden="true">
          <div class="rail-progress-fill" :style="{ width: `${progressPercent}%` }" />
        </div>
      </template>
      <div v-else class="rail-header-compact mono" :title="`${completedCount}/${totalCount}`">
        {{ completedCount }}/{{ totalCount }}
      </div>
    </div>

    <!-- Vertical 4-Step Pipeline -->
    <nav class="rail-steps">
      <div
        v-for="section in sections"
        :key="section.id"
        :class="['pipe-section', 'is-' + sectionState(section.id)]"
      >
        <div v-if="!collapsed" class="rail-group-label">{{ section.label }}</div>
        <div class="rail-group-items">
          <button
            v-for="item in section.items"
            :key="item.key"
            type="button"
            :title="collapsed ? `${stepCode(item.key)} ${item.label}${item.badge ? ` (${item.badge})` : ''}` : undefined"
            :class="['pipe-item pipe-item-sub', {
              active: activeSubStepKey === item.key,
              done: isItemDone(item.key),
            }]"
            @click="$emit('selectSubStep', item.key)"
          >
            <span
              class="pipe-icon"
              :class="{
                'icon-done': isItemDone(item.key) && activeSubStepKey !== item.key,
                'icon-active': activeSubStepKey === item.key,
              }"
            >
              <svg
                v-if="isItemDone(item.key) && activeSubStepKey !== item.key"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="3"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <span v-else class="step-num-badge">{{ stepCode(item.key) }}</span>
            </span>

            <div v-if="!collapsed" class="rail-item-body">
              <div class="rail-item-top">
                <span class="pipe-label">{{ item.label }}</span>
                <span v-if="item.badge" class="rail-item-badge mono">{{ item.badge }}</span>
              </div>
              <span v-if="item.desc" class="rail-item-desc">{{ item.desc }}</span>
            </div>
          </button>
        </div>
      </div>
    </nav>

    <!-- Bottom Controls: Refresh + Collapse Toggle -->
    <div class="rail-footer">
      <button
        v-if="!collapsed"
        type="button"
        class="rail-foot-btn"
        :title="t('episode.sidebar.refreshData')"
        @click="$emit('refresh')"
      >
        <RefreshCw :size="13" :stroke-width="2" />
        <span>{{ t('common.refresh') }}</span>
      </button>
      <button
        type="button"
        class="rail-foot-btn rail-collapse-btn"
        :title="collapsed ? t('episode.sidebar.expand') : t('episode.sidebar.collapse')"
        @click="$emit('toggleCollapse')"
      >
        <PanelLeftOpen v-if="collapsed" :size="14" :stroke-width="2" />
        <PanelLeftClose v-else :size="14" :stroke-width="2" />
        <span v-if="!collapsed">{{ t('episode.sidebar.collapse') }}</span>
      </button>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { PanelLeftClose, PanelLeftOpen, RefreshCw } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  collapsed: boolean
  sections: any[]
  activeSubStepKey: string
  currentStageLabel: string
  currentMainIdx: number
  mainProgressSteps: { id: string; label: string }[]
  sectionState: (id: string) => string
  mainStageDone: (id: string) => boolean
}>()

defineEmits<{
  (e: 'toggleCollapse'): void
  (e: 'selectSubStep', key: string): void
  (e: 'selectMainStage', id: string): void
  (e: 'refresh'): void
}>()

const { t } = useI18n()

const totalCount = computed(() => props.mainProgressSteps?.length || 4)
const completedCount = computed(() =>
  (props.mainProgressSteps || []).filter(step => props.mainStageDone(step.id)).length
)
const progressPercent = computed(() =>
  totalCount.value ? Math.round((completedCount.value / totalCount.value) * 100) : 0
)

function stepCode(key: string): string {
  if (key.startsWith('script:')) return '01'
  if (key === 'prod:assets') return '02'
  if (key === 'prod:videos') return '03'
  return '04'
}

function isItemDone(key: string): boolean {
  if (key.startsWith('script:')) return props.mainStageDone('script')
  if (key === 'prod:assets') return props.mainStageDone('assets')
  if (key === 'prod:videos') return props.mainStageDone('videos')
  if (key === 'export:merge') return props.mainStageDone('export')
  return false
}
</script>

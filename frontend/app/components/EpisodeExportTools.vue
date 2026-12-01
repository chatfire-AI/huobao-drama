<template>
  <div class="export-postprod-bar">
    <label class="export-burn-toggle" :title="isZh ? '使用 FFmpeg 自动提取分镜台词并在成片底部压制高清描边字幕' : 'Burn storyboard dialogue subtitles into merged video'">
      <input
        type="checkbox"
        :checked="burnSubtitles"
        @change="$emit('update:burnSubtitles', ($event.target as HTMLInputElement).checked)"
      />
      <span>{{ isZh ? '合成时烧录台词字幕' : 'Burn Subtitles' }}</span>
    </label>

    <div class="export-postprod-links">
      <a
        class="btn btn-sm"
        :href="srtUrl"
        download
      >
        <FileText :size="11" />
        {{ isZh ? 'SRT 字幕' : 'SRT' }}
      </a>
      <a
        class="btn btn-sm"
        :href="assUrl"
        download
      >
        <FileText :size="11" />
        {{ isZh ? 'ASS 字幕' : 'ASS' }}
      </a>
      <a
        v-if="hasReadyVideos"
        class="btn btn-sm"
        :href="jianyingUrl"
        download
        :title="isZh ? '打包本集分镜视频与时间轴对齐字幕为剪映专业版草稿 ZIP' : 'Export JianyingPro / CapCut desktop draft ZIP'"
      >
        <Clapperboard :size="11" />
        {{ isZh ? '导出剪映草稿 (.zip)' : 'Jianying Draft (.zip)' }}
      </a>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Clapperboard, FileText } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { mergeAPI } from '~/composables/useApi'

const props = defineProps<{
  episodeId: number
  selectedIds: number[]
  hasReadyVideos: boolean
  burnSubtitles: boolean
}>()

defineEmits<{
  (e: 'update:burnSubtitles', v: boolean): void
}>()

const { locale } = useI18n()
const isZh = computed(() => String(locale.value || 'zh').startsWith('zh'))

const filterIds = computed(() => (props.selectedIds?.length ? props.selectedIds : undefined))
const srtUrl = computed(() => mergeAPI.subtitlesUrl(props.episodeId, 'srt', filterIds.value))
const assUrl = computed(() => mergeAPI.subtitlesUrl(props.episodeId, 'ass', filterIds.value))
const jianyingUrl = computed(() => mergeAPI.jianyingDraftUrl(props.episodeId, filterIds.value))
</script>

<style scoped>
.export-postprod-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--bg-1);
}
.export-burn-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-1);
  cursor: pointer;
  user-select: none;
}
.export-postprod-links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
</style>

<template>
  <section class="card svc-group storage-gc-card">
    <div class="svc-group-head">
      <div class="svc-group-heading">
        <span class="svc-group-title">{{ isZh ? '冗余缓存与孤立媒体清理' : 'Orphaned Media Cleanup' }}</span>
        <div class="svc-group-sub">
          {{ isZh ? '自动识别已删除剧集、反复抽卡覆盖且超过 24 小时未被引用的本地媒体文件，安全释放磁盘空间' : 'Scan and clean unreferenced media files older than 24 hours without affecting active projects' }}
        </div>
      </div>
      <div class="gc-actions">
        <button class="btn btn-sm" :disabled="scanning || cleaning" @click="scanOrphans">
          <Loader2 v-if="scanning" :size="12" class="animate-spin" />
          <Search v-else :size="12" />
          {{ isZh ? '扫描可清理项' : 'Scan Orphans' }}
        </button>
        <button
          v-if="scanResult && scanResult.total_files > 0"
          class="btn btn-primary btn-sm"
          :disabled="cleaning"
          @click="cleanOrphans"
        >
          <Loader2 v-if="cleaning" :size="12" class="animate-spin" />
          <Trash2 v-else :size="12" />
          {{ isZh ? `立即释放 ${formatBytes(scanResult.total_bytes)}` : `Free ${formatBytes(scanResult.total_bytes)}` }}
        </button>
      </div>
    </div>

    <div v-if="scanResult" class="gc-result-row">
      <template v-if="scanResult.total_files > 0">
        <div class="gc-summary">
          <strong>{{ isZh ? `发现 ${scanResult.total_files} 个孤立文件` : `${scanResult.total_files} orphaned files found` }}</strong>
          <span class="tag tag-accent mono">{{ formatBytes(scanResult.total_bytes) }}</span>
        </div>
        <div class="gc-buckets">
          <span v-for="(info, bucket) in scanResult.by_bucket" :key="bucket" class="tag mono">
            {{ bucket }}: {{ info.files }} ({{ formatBytes(info.bytes) }})
          </span>
        </div>
      </template>
      <div v-else class="gc-clean-ok">
        <Check :size="14" />
        <span>{{ isZh ? '当前存储目录非常干净，没有可清理的孤立媒体文件' : 'Storage is clean — no orphaned media files found' }}</span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Check, Loader2, Search, Trash2 } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { useI18n } from 'vue-i18n'
import { storageAPI } from '~/composables/useApi'
import { toastError } from '~/composables/useToast'

const emit = defineEmits<{ (e: 'cleaned'): void }>()
const { locale } = useI18n()
const isZh = computed(() => String(locale.value || 'zh').startsWith('zh'))

const scanning = ref(false)
const cleaning = ref(false)
const scanResult = ref<{ total_files: number; total_bytes: number; by_bucket: Record<string, { files: number; bytes: number }> } | null>(null)

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = bytes
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`
}

async function scanOrphans() {
  scanning.value = true
  try {
    scanResult.value = await storageAPI.orphans(7)
  } catch (err) {
    toastError(err)
  } finally {
    scanning.value = false
  }
}

async function cleanOrphans() {
  if (!scanResult.value?.total_files || cleaning.value) return
  cleaning.value = true
  try {
    const res = await storageAPI.gc(7)
    toast.success(
      isZh.value
        ? `已清理 ${res.deleted_files} 个文件，释放 ${formatBytes(res.freed_bytes)}`
        : `Cleaned ${res.deleted_files} files, freed ${formatBytes(res.freed_bytes)}`,
    )
    scanResult.value = { total_files: 0, total_bytes: 0, by_bucket: {} }
    emit('cleaned')
  } catch (err) {
    toastError(err)
  } finally {
    cleaning.value = false
  }
}
</script>

<style scoped>
.storage-gc-card {
  margin-top: 14px;
}
.gc-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.gc-result-row {
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.gc-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-0);
}
.gc-buckets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.gc-clean-ok {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--success);
}
</style>

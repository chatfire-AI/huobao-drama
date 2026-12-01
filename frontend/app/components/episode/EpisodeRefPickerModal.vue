<template>
  <div v-if="open" class="overlay ref-picker-overlay" @click.self="emit('close')">
    <div class="dialog ref-picker-dialog" role="dialog" aria-modal="true">
      <!-- Header -->
      <header class="dialog-head ref-picker-head">
        <div class="ref-picker-head-title">
          <div class="dialog-title ref-picker-title-row">
            <span>{{ isZh ? '选择本镜参考素材' : 'Select Reference Assets' }}</span>
            <span v-if="shotNumber" class="tag mono">#{{ String(shotNumber).padStart(2, '0') }}</span>
          </div>
          <div class="ref-picker-sub">
            {{ isZh
              ? `已绑定 ${boundSlots.length} 项（当前模型上限 ${refLimit} 张参考图）· 点击卡片即可连续勾选或取消`
              : `${boundSlots.length} bound (max ${refLimit} images) · Click cards to toggle` }}
          </div>
        </div>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" :aria-label="t('common.close')" @click="emit('close')">
          <X :size="16" />
        </button>
      </header>

      <!-- Toolbar: Category Tabs + Search -->
      <div class="ref-picker-toolbar">
        <div class="seg ref-picker-tabs">
          <button
            v-for="tab in categoryTabs"
            :key="tab.value"
            type="button"
            class="seg-item"
            :class="{ on: activeCategory === tab.value }"
            @click="activeCategory = tab.value"
          >
            <span>{{ tab.label }}</span>
            <span class="ref-picker-tab-count mono">{{ tab.count }}</span>
          </button>
        </div>

        <div class="ref-picker-search-wrap">
          <Search :size="13" class="ref-picker-search-icon" />
          <input
            ref="searchInputEl"
            v-model="searchQuery"
            type="text"
            class="input ref-picker-search-input"
            :placeholder="isZh ? '搜索角色 / 场景 / 道具名称...' : 'Search assets...'"
          />
          <button v-if="searchQuery" type="button" class="ref-picker-search-clear" @click="searchQuery = ''">
            <X :size="12" />
          </button>
        </div>
      </div>

      <!-- Optional Smart Mention Suggestion Bar -->
      <div v-if="unboundMentioned.length" class="ref-picker-mention-bar">
        <span class="ref-picker-mention-label">
          <Sparkles :size="12" />
          {{ isZh ? '提示词中提及但未绑定：' : 'Mentioned in prompt:' }}
        </span>
        <div class="ref-picker-mention-pills">
          <button
            v-for="asset in unboundMentioned"
            :key="asset.key"
            type="button"
            class="ref-sync-pill"
            @click="emit('bind', asset)"
          >
            <Plus :size="10" />
            <span>{{ asset.displayName }}</span>
          </button>
        </div>
        <button type="button" class="btn btn-sm ref-sync-btn ref-picker-sync-all" @click="emit('sync-mentioned')">
          {{ isZh ? `一键补绑 (${unboundMentioned.length})` : `Bind All (${unboundMentioned.length})` }}
        </button>
      </div>

      <!-- Visual Asset Card Grid -->
      <div class="dialog-body ref-picker-body">
        <div v-if="filteredAssets.length" class="ref-picker-grid">
          <div
            v-for="asset in filteredAssets"
            :key="asset.key"
            :class="['ref-picker-card', 'is-' + asset.kind, { bound: asset.bound, 'not-ready': !asset.ready }]"
            role="button"
            tabindex="0"
            :aria-pressed="asset.bound"
            @click="emit('toggle', asset)"
            @keydown.enter.prevent="emit('toggle', asset)"
            @keydown.space.prevent="emit('toggle', asset)"
          >
            <div class="ref-picker-card-media">
              <img
                v-if="asset.ready"
                :src="thumbOf(assetImageSrc({ imageUrl: asset.imageUrl }))"
                :alt="asset.displayName"
                loading="lazy"
                @error="thumbFallback($event, assetImageSrc({ imageUrl: asset.imageUrl }))"
              />
              <div v-else class="ref-picker-card-empty">
                <span class="ref-picker-empty-short">{{ asset.short }}</span>
                <span class="ref-picker-empty-text">{{ t('episode.ref.notReady') }}</span>
              </div>

              <!-- Top-left Badge: Bound Order (图1) or Kind Label -->
              <span
                v-if="asset.bound && asset.ready && orderOf(asset)"
                :class="['ref-picker-badge', 'is-order', 'is-' + asset.kind, 'mono']"
              >
                {{ isZh ? `图${orderOf(asset)}` : `#${orderOf(asset)}` }}
              </span>
              <span v-else-if="asset.bound && !asset.ready" class="ref-picker-badge is-pending mono">
                {{ isZh ? '待图' : 'Pending' }}
              </span>
              <span v-else :class="['ref-picker-badge', 'is-kind', 'is-' + asset.kind]">
                {{ asset.typeLabel }}
              </span>

              <!-- Top-right Check Indicator -->
              <span :class="['ref-picker-check', { on: asset.bound }]" aria-hidden="true">
                <Check v-if="asset.bound" :size="11" :stroke-width="3" />
              </span>

              <!-- Hover Quick Actions on Thumbnail -->
              <div class="ref-picker-media-actions">
                <button
                  v-if="asset.ready"
                  type="button"
                  class="ref-picker-mini-act"
                  :title="isZh ? '查看大图' : 'Preview image'"
                  @click.stop="emit('preview', { src: assetImageSrc({ imageUrl: asset.imageUrl }), title: `${asset.name} ${asset.typeLabel}` })"
                >
                  <Maximize2 :size="11" />
                </button>
                <button
                  type="button"
                  class="ref-picker-mini-act"
                  :title="isZh ? `插入 @${asset.mentionValue} 到提示词` : `Insert @${asset.mentionValue}`"
                  @click.stop="emit('insert-mention', asset)"
                >
                  <AtSign :size="11" />
                </button>
              </div>
            </div>

            <div class="ref-picker-card-info">
              <div class="ref-picker-card-name" :title="asset.name">{{ asset.displayName }}</div>
              <div class="ref-picker-card-sub">
                <select
                  v-if="asset.kind === 'character' && asset.bound && asset.stylings?.length"
                  class="storyboard-styling-select ref-picker-styling-select"
                  :title="t('episode.styling.shotSelectTitle')"
                  :value="asset.selectedStylingId ? String(asset.selectedStylingId) : ''"
                  @click.stop
                  @change="emit('change-styling', { charId: asset.id, stylingId: $event.target.value })"
                >
                  <option value="">{{ t('episode.styling.defaultTab') }}</option>
                  <option v-for="st in asset.stylings" :key="st.id" :value="String(st.id)">
                    {{ st.name }}{{ (st.image_url || st.imageUrl) ? '' : ` (${t('episode.styling.pendingShort')})` }}
                  </option>
                </select>
                <button
                  v-else-if="!asset.ready"
                  type="button"
                  class="storyboard-ref-goto"
                  @click.stop="emit('goto-generate', asset)"
                >
                  {{ t('episode.ref.gotoGenerate') }}
                </button>
                <span v-else class="ref-picker-card-meta truncate" :title="asset.meta">{{ asset.meta }}</span>
              </div>
            </div>
          </div>
        </div>

        <div v-else class="ref-picker-empty-state">
          <div class="ref-picker-empty-title">
            {{ assets.length
              ? (isZh ? '没有匹配的素材' : 'No matching assets')
              : t('episode.ref.empty') }}
          </div>
          <button v-if="searchQuery || activeCategory !== 'all'" type="button" class="btn btn-sm" @click="resetFilters">
            {{ isZh ? '重置筛选' : 'Reset filters' }}
          </button>
        </div>
      </div>

      <!-- Footer -->
      <footer class="dialog-foot ref-picker-foot">
        <div class="ref-picker-foot-left">
          <div v-if="boundSlots.length" class="ref-picker-selected-strip">
            <span
              v-for="slot in boundSlots.slice(0, 6)"
              :key="slot.key"
              :class="['ref-picker-selected-pill', 'is-' + slot.kind]"
            >
              <b class="mono">{{ slot.ready && slot.refOrder ? `图${slot.refOrder}` : '待' }}</b>
              <span class="truncate">{{ slot.displayName }}</span>
            </span>
            <span v-if="boundSlots.length > 6" class="ref-picker-selected-more mono">+{{ boundSlots.length - 6 }}</span>
          </div>
          <span v-else class="ref-picker-foot-hint">
            {{ isZh ? '点击上方素材卡片即可添加到本镜' : 'Click any card above to bind' }}
          </span>
        </div>

        <div class="ref-picker-foot-right">
          <button
            v-if="boundSlots.length"
            type="button"
            class="btn btn-sm btn-ghost ref-picker-clear-btn"
            @click="emit('clear-all')"
          >
            {{ isZh ? '清空本镜' : 'Clear Shot' }}
          </button>
          <button type="button" class="btn btn-sm" @click="emit('open-batch-bind')">
            <Link2 :size="12" />
            {{ selectedBatchCount
              ? (isZh ? `批量应用 (${selectedBatchCount} 镜)` : `Batch (${selectedBatchCount})`)
              : (isZh ? '批量绑定' : 'Batch Bind') }}
          </button>
          <button type="button" class="btn btn-primary btn-sm" @click="emit('close')">
            {{ isZh ? '完成' : 'Done' }}
          </button>
        </div>
      </footer>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { X, Search, Check, Maximize2, AtSign, Sparkles, Plus, Link2 } from 'lucide-vue-next'
import { thumbOf, thumbFallback } from '~/composables/useMedia'

const props = defineProps({
  open: { type: Boolean, default: false },
  shotNumber: { type: Number, default: 0 },
  assets: { type: Array, default: () => [] },
  boundSlots: { type: Array, default: () => [] },
  unboundMentioned: { type: Array, default: () => [] },
  refLimit: { type: Number, default: 9 },
  selectedBatchCount: { type: Number, default: 0 },
})

const emit = defineEmits([
  'close',
  'toggle',
  'bind',
  'sync-mentioned',
  'clear-all',
  'change-styling',
  'preview',
  'goto-generate',
  'insert-mention',
  'open-batch-bind',
])

const { t, locale } = useI18n()
const isZh = computed(() => locale.value.startsWith('zh'))

const activeCategory = ref('all') // 'all' | 'scene' | 'character' | 'prop' | 'bound'
const searchQuery = ref('')
const searchInputEl = ref(null)

watch(() => props.open, (isOpen) => {
  if (isOpen) {
    activeCategory.value = 'all'
    searchQuery.value = ''
    nextTick(() => searchInputEl.value?.focus())
  }
})

function onKeydown(e) {
  if (props.open && e.key === 'Escape') {
    emit('close')
  }
}
onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

function assetImageSrc(item) {
  const raw = item?.image_url || item?.imageUrl || ''
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw) || raw.startsWith('/') || raw.startsWith('data:')) return raw
  return `/${raw}`
}

const boundOrderMap = computed(() => {
  const m = new Map()
  for (const s of props.boundSlots) {
    if (s.refOrder) m.set(s.key, s.refOrder)
  }
  return m
})

function orderOf(asset) {
  return boundOrderMap.value.get(asset.key) || null
}

const categoryTabs = computed(() => {
  const list = props.assets
  const countOf = (kind) => list.filter(a => a.kind === kind).length
  const tabs = [
    { value: 'all', label: isZh.value ? '全部' : 'All', count: list.length },
    { value: 'scene', label: t('common.scene'), count: countOf('scene') },
    { value: 'character', label: t('common.role'), count: countOf('character') },
    { value: 'prop', label: t('common.prop'), count: countOf('prop') },
  ]
  if (props.boundSlots.length > 0) {
    tabs.push({ value: 'bound', label: isZh.value ? '已选' : 'Selected', count: props.boundSlots.length })
  }
  return tabs
})

const filteredAssets = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  const kindOrder = { scene: 0, character: 1, prop: 2 }
  return [...props.assets]
    .filter(a => {
      if (activeCategory.value === 'bound') {
        if (!a.bound) return false
      } else if (activeCategory.value !== 'all' && a.kind !== activeCategory.value) {
        return false
      }
      if (!q) return true
      return String(a.name || '').toLowerCase().includes(q)
        || String(a.displayName || '').toLowerCase().includes(q)
        || String(a.meta || '').toLowerCase().includes(q)
    })
    .sort((a, b) => (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9))
})

function resetFilters() {
  activeCategory.value = 'all'
  searchQuery.value = ''
}
</script>

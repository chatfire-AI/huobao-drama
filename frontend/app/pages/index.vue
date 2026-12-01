<template>
  <div class="page">
    <div class="gallery-container">
      <!-- Editorial Creative Hero -->
      <header class="gallery-hero">
        <div class="hero-copy">
          <h1 class="launcher-title">{{ t('index.hero.title') }}</h1>
          <p class="launcher-sub">{{ t('index.hero.sub') }}</p>
        </div>

        <div class="head-actions">
          <button class="btn btn-icon btn-ghost tour-help-btn" :title="t('tour.helpTitle')" @click="startTour('index', INDEX_TOUR, t)">
            <CircleHelp :size="16" :stroke-width="1.8" />
          </button>
          <button class="btn btn-primary btn-lg" @click="showCreate = true">
            <Plus :size="16" :stroke-width="2.2" />
            {{ t('index.create') }}
          </button>
        </div>
      </header>

      <!-- Floating Glass Filter & Search Bar -->
      <div class="floating-toolbar">
        <label class="search-pill">
          <Search :size="15" :stroke-width="1.8" class="search-icon" />
          <input v-model.trim="searchKeyword" class="search-input" :placeholder="t('index.searchPlaceholder')" />
        </label>

        <div class="filter-pills">
          <button
            v-for="f in filters"
            :key="f.value"
            type="button"
            class="filter-pill"
            :class="{ on: statusFilter === f.value }"
            @click="statusFilter = f.value"
          >
            {{ f.label }}
          </button>
        </div>

        <div class="sort-select-wrap">
          <BaseSelect v-model="sortMode" :options="sortOptions" :searchable="false" />
        </div>
      </div>

      <!-- Loading Skeleton -->
      <div v-if="loading" class="project-grid">
        <div v-for="i in 8" :key="i" class="skeleton-card">
          <div class="skeleton-cover"></div>
          <div class="skeleton-body">
            <div class="skeleton-line w-60"></div>
            <div class="skeleton-line w-40"></div>
          </div>
        </div>
      </div>

      <!-- Borderless Creative Gallery Grid -->
      <div v-else-if="filteredDramas.length" class="project-grid">
        <article
          v-for="(d, i) in filteredDramas"
          :key="d.id"
          class="gallery-card"
          :style="{ animationDelay: `${Math.min(i, 12) * 0.035}s` }"
          tabindex="0"
          role="button"
          :aria-label="t('index.openProjectAria', { title: d.title })"
          @click="openDrama(d)"
          @keydown.enter.prevent="openDrama(d)"
          @keydown.space.prevent="openDrama(d)"
        >
          <div class="gallery-cover" :style="!coverImageOf(d) ? pastelGradient(i) : undefined">
            <img
              v-if="coverImageOf(d)"
              :src="thumbOf(coverImageOf(d))"
              :alt="d.title"
              class="poster-img"
              loading="lazy"
              @error="onPosterError($event, d)"
            />
            <span v-else class="art-monogram">{{ coverInitial(d) }}</span>

            <!-- Minimal Frosted Status Pill -->
            <div class="status-wrap" @click.stop>
              <AppMenu
                :open="statusMenuId === d.id"
                placement="bottom-start"
                :min-width="124"
                @update:open="(v) => { statusMenuId = v ? d.id : null }"
              >
                <template #trigger>
                  <button type="button" class="glass-chip status-badge" :title="t('index.statusBadgeTitle')">
                    <span class="status-dot" :class="statusDotClass(d)"></span>
                    {{ projectStatus(d) }}
                  </button>
                </template>
                <AppMenuItem
                  v-for="s in statusOptions"
                  :key="s.value"
                  :selected="currentStatus(d) === s.value"
                  @click="setDramaStatus(d, s.value)"
                >{{ s.label }}</AppMenuItem>
              </AppMenu>
            </div>

            <!-- Hover Context Menu -->
            <div class="more-wrap" @click.stop>
              <AppMenu
                :open="activeMenuId === d.id"
                placement="bottom-end"
                :min-width="144"
                @update:open="(v) => { activeMenuId = v ? d.id : null }"
              >
                <template #trigger>
                  <button class="glass-icon-btn cover-more" type="button" :title="t('common.more')">
                    <MoreHorizontal :size="15" :stroke-width="2" />
                  </button>
                </template>
                <AppMenuItem @click="activeMenuId = null; openDrama(d)">{{ t('index.openProject') }}</AppMenuItem>
                <AppMenuItem danger @click="activeMenuId = null; dramaToDelete = d">{{ t('index.deleteProject') }}</AppMenuItem>
              </AppMenu>
            </div>

            <span v-if="d.aspect_ratio && d.aspect_ratio !== 'adaptive'" class="cover-ratio">
              {{ d.aspect_ratio }}
            </span>
          </div>

          <div class="gallery-caption">
            <div class="caption-top">
              <h2 class="project-name truncate">{{ d.title }}</h2>
              <span class="caption-time">{{ fmtDate(d.updated_at || d.updatedAt) }}</span>
            </div>
            <div class="caption-sub">
              <span v-if="d.style" class="style-dot-label">{{ styleLabel(d.style) }}</span>
              <span v-if="d.style" class="caption-sep">·</span>
              <span>{{ t('index.projectMeta', { chars: d.characters?.length || 0, scenes: d.scenes?.length || 0, eps: d.episodes?.length || 0 }) }}</span>
            </div>
          </div>
        </article>
      </div>

      <!-- Airy Empty Canvas -->
      <div v-else class="empty-canvas">
        <div class="empty-orb">
          <Sparkles :size="26" :stroke-width="1.6" />
        </div>
        <p class="empty-title">{{ dramas.length ? t('index.emptyFilteredTitle') : t('index.emptyTitle') }}</p>
        <p class="empty-desc">{{ dramas.length ? t('index.emptyFilteredDesc') : t('index.emptyDesc') }}</p>
        <button v-if="!dramas.length" class="btn btn-primary btn-lg mt-2" @click="showCreate = true">
          <Plus :size="16" :stroke-width="2.2" />
          {{ t('index.create') }}
        </button>
      </div>
    </div>

    <!-- Create Project Modal -->
    <div v-if="showCreate" class="overlay" @click.self="showCreate = false">
      <div class="dialog create-dialog">
        <div class="dialog-head">
          <div class="modal-icon">
            <Sparkles :size="18" :stroke-width="1.9" />
          </div>
          <div class="dialog-head-copy">
            <h2 class="dialog-title">{{ t('index.createDialog.title') }}</h2>
            <p class="dialog-desc">{{ t('index.createDialog.desc') }}</p>
          </div>
        </div>
        <form @submit.prevent="create" class="dialog-form">
          <div class="dialog-body">
            <label class="field">
              <span class="field-label">{{ t('index.createDialog.name') }} <span class="required">*</span></span>
              <input v-model="form.title" class="input" :placeholder="t('index.createDialog.namePlaceholder')" required autofocus />
            </label>
            <label class="field">
              <span class="field-label">{{ t('index.createDialog.style') }}</span>
              <BaseSelect v-model="form.style" :options="styleSelectOptions" :placeholder="t('index.createDialog.stylePlaceholder')" searchable />
              <span v-if="selectedStyleDesc" class="field-hint">{{ selectedStyleDesc }}</span>
            </label>
            <label class="field">
              <span class="field-label">{{ t('index.createDialog.aspectRatio') }}</span>
              <BaseSelect v-model="form.aspect_ratio" :options="aspectRatioOptions" :placeholder="t('index.createDialog.aspectRatioPlaceholder')" :searchable="false" />
              <span class="field-hint">{{ t('index.createDialog.aspectRatioHint') }}</span>
            </label>
          </div>
          <div class="dialog-foot">
            <button type="button" class="btn btn-ghost" @click="showCreate = false">{{ t('common.cancel') }}</button>
            <button type="submit" class="btn btn-primary">
              <Plus :size="14" :stroke-width="2.2" />
              {{ t('index.createDialog.submit') }}
            </button>
          </div>
        </form>
      </div>
    </div>

    <ConfirmDialog
      :open="!!dramaToDelete"
      :title="t('index.deleteDialog.title')"
      :message="t('index.deleteDialog.message', { title: dramaToDelete?.title })"
      :loading="deletingDrama"
      @confirm="confirmDelDrama"
      @cancel="dramaToDelete = null"
    />
  </div>
</template>

<script setup>
import { toast } from 'vue-sonner'
import { toastError } from '~/composables/useToast'
import { useI18n } from 'vue-i18n'
import {
  CircleHelp,
  Plus,
  Search,
  MoreHorizontal,
  Sparkles,
} from 'lucide-vue-next'
import { dramaAPI, stylePresetAPI } from '~/composables/useApi'
import { thumbOf, thumbFallback } from '~/composables/useMedia'
import BaseSelect from '~/components/BaseSelect.vue'
import { startTour, autoTour } from '~/composables/useTour'

const { t, locale } = useI18n()

const dramas = ref([])
const loading = ref(false)
const showCreate = ref(false)
const searchKeyword = ref('')
const statusFilter = ref('all')
const sortMode = ref('updated')
const brokenPosters = ref(new Set())

// Soft artistic aura palettes for projects without cover images yet
const ART_SURFACES = [
  'linear-gradient(135deg, rgba(139, 92, 246, 0.13) 0%, rgba(236, 72, 153, 0.09) 100%)',
  'linear-gradient(135deg, rgba(56, 189, 248, 0.13) 0%, rgba(99, 102, 241, 0.1) 100%)',
  'linear-gradient(135deg, rgba(251, 146, 60, 0.13) 0%, rgba(244, 114, 182, 0.1) 100%)',
  'linear-gradient(135deg, rgba(52, 211, 153, 0.13) 0%, rgba(56, 189, 248, 0.09) 100%)',
]
function pastelGradient(idx) {
  return { background: ART_SURFACES[idx % ART_SURFACES.length] }
}

const sortOptions = computed(() => ([
  { label: t('index.sortUpdated'), value: 'updated' },
  { label: t('index.sortTitle'), value: 'title' },
]))
const activeMenuId = ref(null)
const dramaToDelete = ref(null)
const deletingDrama = ref(false)
const form = ref({ title: '', style: '', aspect_ratio: '16:9' })
const stylePresets = ref([])
const styleSelectOptions = computed(() => stylePresets.value.map(p => ({ label: p.name, value: p.value })))
const selectedStyleDesc = computed(() => stylePresets.value.find(p => p.value === form.value.style)?.description || '')

const aspectRatioOptions = computed(() => ([
  { label: t('index.ratio.landscape'), value: '16:9' },
  { label: t('index.ratio.portrait'), value: '9:16' },
  { label: t('index.ratio.square'), value: '1:1' },
  { label: t('index.ratio.adaptive'), value: 'adaptive' },
]))
const filters = computed(() => ([
  { label: t('index.status.all'), value: 'all' },
  { label: t('index.status.draft'), value: 'draft' },
  { label: t('index.status.active'), value: 'active' },
  { label: t('index.status.completed'), value: 'completed' },
]))
const statusOptions = computed(() => ([
  { label: t('index.status.draft'), value: 'draft' },
  { label: t('index.status.active'), value: 'active' },
  { label: t('index.status.completed'), value: 'completed' },
]))
const statusMenuId = ref(null)

function currentStatus(d) { return d.status || 'draft' }
function projectStatus(d) { return statusOptions.value.find(s => s.value === currentStatus(d))?.label || t('index.status.draft') }
function statusDotClass(d) { return currentStatus(d) === 'active' ? 'on' : currentStatus(d) === 'completed' ? 'done' : '' }

function normalizeMediaUrl(raw) {
  if (!raw || typeof raw !== 'string') return ''
  const v = raw.trim()
  if (!v) return ''
  return /^https?:\/\//i.test(v) || v.startsWith('/') ? v : `/${v}`
}

function coverImageOf(d) {
  if (!d || brokenPosters.value.has(d.id)) return ''
  const direct = normalizeMediaUrl(d.thumbnail || d.cover_url || d.coverUrl)
  if (direct) return direct
  for (const s of d.scenes || []) {
    const img = normalizeMediaUrl(s?.image_url || s?.imageUrl || s?.local_path || s?.localPath)
    if (img) return img
  }
  for (const c of d.characters || []) {
    const img = normalizeMediaUrl(c?.image_url || c?.imageUrl || c?.local_path || c?.localPath)
    if (img) return img
  }
  return ''
}

function onPosterError(event, d) {
  const full = coverImageOf(d)
  const img = event?.target
  if (img && full && img.src && !img.dataset.retriedFull) {
    img.dataset.retriedFull = '1'
    thumbFallback(event, full)
    return
  }
  if (d?.id) {
    brokenPosters.value = new Set(brokenPosters.value).add(d.id)
  }
}

async function setDramaStatus(d, status) {
  statusMenuId.value = null
  if (currentStatus(d) === status) return
  const prev = d.status
  d.status = status
  try {
    await dramaAPI.update(d.id, { status })
  } catch (e) {
    d.status = prev
    toastError(e)
  }
}

function styleLabel(key) {
  return stylePresets.value.find(p => p.value === key)?.name || key || ''
}

function coverInitial(d) {
  return String(d.title || '?').trim().slice(0, 1).toUpperCase() || '?'
}

const filteredDramas = computed(() => {
  const keyword = searchKeyword.value.trim().toLowerCase()
  const items = dramas.value.filter((d) => {
    const text = [d.title, d.style, styleLabel(d.style), projectStatus(d)].filter(Boolean).join(' ').toLowerCase()
    const matchesSearch = !keyword || text.includes(keyword)
    const matchesStatus = statusFilter.value === 'all' || currentStatus(d) === statusFilter.value
    return matchesSearch && matchesStatus
  })

  return [...items].sort((a, b) => {
    if (sortMode.value === 'title') return String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN')
    return new Date(b.updated_at || b.updatedAt || 0).getTime() - new Date(a.updated_at || a.updatedAt || 0).getTime()
  })
})

async function load() {
  loading.value = true
  try {
    const [res, presets] = await Promise.all([dramaAPI.list(), stylePresetAPI.list()])
    dramas.value = res.items || []
    stylePresets.value = presets || []
    if (!form.value.style && stylePresets.value.length) {
      form.value.style = stylePresets.value[0].value
    }
  } catch (e) {
    toastError(e)
  } finally {
    loading.value = false
  }
}

async function create() {
  if (!form.value.title?.trim()) return
  try {
    const d = await dramaAPI.create(form.value)
    showCreate.value = false
    navigateTo(`/drama/${d.id}`)
  } catch (e) {
    toastError(e)
  }
}

async function confirmDelDrama() {
  const d = dramaToDelete.value
  if (!d) return
  try {
    deletingDrama.value = true
    await dramaAPI.del(d.id)
    toast.success(t('index.deleted'))
    dramaToDelete.value = null
    load()
  } catch (e) {
    toastError(e)
  } finally {
    deletingDrama.value = false
  }
}

function openDrama(d) {
  activeMenuId.value = null
  navigateTo(`/drama/${d.id}`)
}

function fmtDate(s) {
  if (!s) return ''
  const d = new Date(s)
  const now = new Date()
  const diff = now.getTime() - d.getTime()
  if (diff < 60000) return t('index.time.justNow')
  if (diff < 3600000) return t('index.time.minutesAgo', { n: Math.floor(diff / 60000) })
  if (diff < 86400000) return t('index.time.hoursAgo', { n: Math.floor(diff / 3600000) })
  if (diff < 604800000) return t('index.time.daysAgo', { n: Math.floor(diff / 86400000) })
  return d.toLocaleDateString(locale.value === 'zh' ? 'zh-CN' : locale.value, { month: 'short', day: 'numeric' })
}

onMounted(load)

const INDEX_TOUR = [
  { element: '#__nuxt', titleKey: 'tour.index.welcome.title', descKey: 'tour.index.welcome.desc' },
  { element: '.nav-link[href="/settings"]', titleKey: 'tour.index.settings.title', descKey: 'tour.index.settings.desc', popoverSide: 'bottom' },
  { element: '.head-actions .btn-primary', titleKey: 'tour.index.create.title', descKey: 'tour.index.create.desc', popoverSide: 'bottom', popoverAlign: 'end' },
]
onMounted(() => setTimeout(() => autoTour('index', INDEX_TOUR, t), 600))
</script>

<style scoped>
.page {
  height: 100%;
  overflow-y: auto;
  padding: 26px 28px 56px;
  animation: fadeUp 0.25s var(--ease-out) both;
}

.gallery-container {
  width: 100%;
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

/* === Clean Page Header === */
.gallery-hero {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 20px;
}

.hero-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.launcher-title {
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.2;
  color: var(--text-0);
}

.launcher-sub {
  font-size: 13.5px;
  color: var(--text-2);
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* === Clean Filter & Search Toolbar === */
.floating-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 24px;
}

.search-pill {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 260px;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--radius);
  background: var(--bg-0);
  border: 1px solid var(--border);
  flex-shrink: 0;
  transition: border-color 0.16s, box-shadow 0.16s;
}
.search-pill:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-bg);
}
.search-icon {
  color: var(--text-3);
  flex-shrink: 0;
}
.search-input {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-0);
  font-family: var(--font-body);
  font-size: 13px;
}
.search-input::placeholder { color: var(--text-3); }

.filter-pills {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--radius);
  background: var(--overlay-track);
  overflow-x: auto;
}
.filter-pill {
  appearance: none;
  cursor: pointer;
  height: 30px;
  padding: 0 13px;
  border: none;
  border-radius: calc(var(--radius) - 2px);
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 550;
  white-space: nowrap;
  transition: all 0.16s var(--ease-out);
}
.filter-pill:hover { color: var(--text-0); }
.filter-pill.on {
  background: var(--seg-active-bg);
  color: var(--text-0);
  font-weight: 650;
  box-shadow: var(--shadow-xs);
}

.sort-select-wrap {
  margin-left: auto;
  width: 140px;
  flex-shrink: 0;
}

/* === Project Cards Grid === */
.project-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(270px, 1fr));
  gap: 20px;
}

.gallery-card {
  display: flex;
  flex-direction: column;
  border-radius: var(--radius-lg);
  background: var(--surface-raised);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-card);
  overflow: hidden;
  cursor: pointer;
  animation: fadeUp 0.25s var(--ease-out) both;
  transition: transform 0.2s var(--ease-out), box-shadow 0.2s var(--ease-out), border-color 0.2s var(--ease-out);
}
.gallery-card:hover {
  transform: translateY(-2px);
  border-color: var(--border-hover);
  box-shadow: var(--shadow-lift);
}
.gallery-card:focus-visible {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--button-focus);
}

.gallery-cover {
  position: relative;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-2);
  border-bottom: 1px solid var(--border-subtle);
}

.poster-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 0.35s var(--ease-out);
}
.gallery-card:hover .poster-img {
  transform: scale(1.03);
}

.art-monogram {
  font-size: 40px;
  font-weight: 750;
  color: var(--text-0);
  opacity: 0.22;
  user-select: none;
}

.status-wrap { position: absolute; top: 10px; left: 10px; z-index: 2; }
.glass-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 25px;
  padding: 0 10px;
  border: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: var(--radius-pill);
  background: rgba(255, 255, 255, 0.86);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: #1e293b;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: var(--shadow-xs);
}
:root[data-theme="dark"] .glass-chip {
  background: rgba(22, 25, 34, 0.82);
  border-color: rgba(255, 255, 255, 0.14);
  color: #f1f5f9;
}

.status-dot { width: 6px; height: 6px; border-radius: 50%; background: #94a3b8; }
.status-dot.on { background: #10b981; }
.status-dot.done { background: #4f46e5; }

.more-wrap { position: absolute; top: 10px; right: 10px; z-index: 2; }
.glass-icon-btn {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.55);
  background: rgba(255, 255, 255, 0.86);
  backdrop-filter: blur(12px);
  color: #1e293b;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.16s;
}
:root[data-theme="dark"] .glass-icon-btn {
  background: rgba(22, 25, 34, 0.82);
  border-color: rgba(255, 255, 255, 0.14);
  color: #f1f5f9;
}
.gallery-card:hover .cover-more,
.more-wrap:focus-within .cover-more { opacity: 1; }

.cover-ratio {
  position: absolute;
  right: 10px;
  bottom: 10px;
  padding: 2px 7px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.65);
  color: #fff;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
}

.gallery-caption {
  padding: 13px 15px 14px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.caption-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.project-name {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
  color: var(--text-0);
}
.caption-time {
  font-size: 11.5px;
  color: var(--text-3);
  white-space: nowrap;
  flex-shrink: 0;
}
.caption-sub {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
  overflow: hidden;
  white-space: nowrap;
}
.style-dot-label { color: var(--accent-text); font-weight: 600; }
.caption-sep { color: var(--text-3); }

/* Skeleton */
.skeleton-card { border-radius: var(--radius-lg); background: var(--surface-raised); border: 1px solid var(--border); overflow: hidden; }
.skeleton-cover { aspect-ratio: 16 / 9; background: var(--bg-2); animation: skeleton-pulse 1.4s ease-in-out infinite alternate; }
.skeleton-body { padding: 14px; display: grid; gap: 8px; }
.skeleton-line { height: 12px; border-radius: 6px; background: var(--bg-2); animation: skeleton-pulse 1.4s ease-in-out infinite alternate; }
.skeleton-line.w-60 { width: 60%; }
.skeleton-line.w-40 { width: 40%; }
@keyframes skeleton-pulse { to { opacity: 0.5; } }

/* Empty State */
.empty-canvas {
  flex: 1;
  min-height: 320px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border-radius: var(--radius-lg);
  border: 1px dashed var(--border-strong);
  background: var(--surface-raised);
  text-align: center;
}
.empty-orb {
  width: 56px;
  height: 56px;
  border-radius: 14px;
  background: var(--accent-bg);
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 4px;
}
.empty-title { font-size: 16px; font-weight: 650; color: var(--text-0); }
.empty-desc { font-size: 13px; color: var(--text-2); max-width: 300px; line-height: 1.6; }

/* Create Dialog */
.create-dialog { width: 468px; max-width: calc(100vw - 32px); }
.dialog-head-copy { display: flex; flex-direction: column; gap: 2px; }
.dialog-desc { font-size: 12.5px; color: var(--text-2); }
.modal-icon {
  width: 40px;
  height: 40px;
  flex: 0 0 auto;
  border-radius: 10px;
  background: var(--accent-bg);
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
}
.dialog-form { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.dialog-body { display: flex; flex-direction: column; gap: 16px; }
.field { display: flex; flex-direction: column; gap: 6px; }
.field-label { font-size: 12.5px; font-weight: 600; color: var(--text-1); }
.required { color: var(--error); }
.field-hint { font-size: 11.5px; color: var(--text-3); line-height: 1.5; }

@media (max-width: 860px) {
  .page { padding: 20px 16px 40px; }
  .gallery-hero { flex-wrap: wrap; }
  .floating-toolbar { flex-wrap: wrap; }
  .search-pill { width: 100%; }
  .sort-select-wrap { margin-left: 0; }
  .project-grid { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; }
  .cover-more { opacity: 1; }
}
</style>

<template>
  <div class="shell">
    <!-- Unified 56px Top Header -->
    <header class="topbar">
      <div class="topbar-left">
        <button class="brand" @click="navigateTo('/')">
          <div class="brand-mark">
            <img v-if="showBrandImage" :src="brandLogo" alt="火宝短剧" class="brand-logo" @error="showBrandImage = false" />
            <span v-else class="brand-fallback">火</span>
          </div>
          <span class="brand-name">火宝短剧</span>
        </button>
      </div>

      <nav class="topbar-nav">
        <NuxtLink
          to="/"
          class="nav-link"
          :class="{ active: route.path === '/' || route.path.startsWith('/drama') }"
        >
          <LayoutGrid :size="15" :stroke-width="1.9" />
          <span>{{ t('layout.nav.projects') }}</span>
        </NuxtLink>
        <NuxtLink
          to="/settings"
          class="nav-link"
          :class="{ active: route.path === '/settings' }"
        >
          <Settings :size="15" :stroke-width="1.9" />
          <span>{{ t('layout.nav.settings') }}</span>
          <span v-if="missingConfigLabels.length" class="nav-dot" />
        </NuxtLink>
      </nav>

      <div class="topbar-right">
        <ThemeToggle />
        <LocaleSwitcher />
        <a
          class="github-link"
          href="https://github.com/chatfire-AI/huobao-drama"
          target="_blank"
          rel="noopener"
          aria-label="GitHub"
          title="GitHub"
        >
          <Github :size="15" :stroke-width="1.8" />
        </a>
      </div>
    </header>

    <!-- AI 服务未配置提示条 -->
    <div v-if="missingConfigLabels.length && route.path !== '/settings'" class="config-banner">
      <TriangleAlert :size="14" :stroke-width="1.9" />
      <span>{{ t('layout.banner.missing', { types: missingConfigLabels.join(t('common.listJoin')) }) }}</span>
      <NuxtLink to="/settings" class="config-banner-link">{{ t('layout.banner.goSettings') }} →</NuxtLink>
    </div>

    <main class="content">
      <slot />
    </main>
  </div>
</template>

<script setup>
import { LayoutGrid, Settings, TriangleAlert, Github } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { aiConfigAPI } from '~/composables/useApi'
import brandLogo from '~/assets/brand-logo.png'

const { t, locale } = useI18n()
const route = useRoute()
const showBrandImage = ref(true)

const SERVICE_TYPE_LABELS = computed(() => ({
  text: t('common.serviceType.text'),
  image: t('common.serviceType.image'),
  video: t('common.serviceType.video'),
}))
const missingConfigLabels = ref([])

async function checkAiConfigs() {
  try {
    const configs = await aiConfigAPI.list()
    const labels = SERVICE_TYPE_LABELS.value
    missingConfigLabels.value = Object.entries(labels)
      .filter(([type]) => !configs.some(c => c.service_type === type && c.is_active))
      .map(([, label]) => label)
  } catch { /* 配置检查失败不阻塞页面 */ }
}

onMounted(checkAiConfigs)
watch(() => route.path, checkAiConfigs)
watch(locale, checkAiConfigs)
</script>

<style scoped>
.shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  background:
    radial-gradient(980px 360px at 12% -6%, rgba(79, 70, 229, 0.075), transparent 68%),
    radial-gradient(860px 320px at 88% -4%, rgba(14, 165, 233, 0.06), transparent 64%),
    var(--bg-base);
}
:root[data-theme="dark"] .shell {
  background:
    radial-gradient(980px 360px at 15% -8%, rgba(99, 102, 241, 0.13), transparent 68%),
    radial-gradient(820px 300px at 88% -5%, rgba(56, 189, 248, 0.08), transparent 64%),
    var(--bg-base);
}

.topbar {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  height: 60px;
  padding: 0 28px;
  background: var(--header-bg);
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
  z-index: 20;
}

.topbar-left {
  display: flex;
  align-items: center;
}

.brand {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 5px 10px 5px 4px;
  border: none;
  border-radius: var(--radius);
  background: transparent;
  cursor: pointer;
  transition: background 0.16s var(--ease-out);
}
.brand:hover { background: var(--bg-hover); }
.brand-mark {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.brand-logo { width: 24px; height: 24px; object-fit: contain; display: block; }
.brand-fallback { font-size: 14px; font-weight: 700; color: var(--accent); }
.brand-name { font-size: 15px; font-weight: 700; letter-spacing: -0.02em; color: var(--text-0); }

.topbar-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px;
  border-radius: var(--radius);
  background: var(--overlay-track);
}

.nav-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 16px;
  border-radius: calc(var(--radius) - 2px);
  font-size: 13px;
  font-weight: 550;
  color: var(--text-2);
  text-decoration: none;
  transition: all 0.16s var(--ease-out);
}
.nav-link:hover { color: var(--text-0); }
.nav-link.active {
  background: var(--seg-active-bg);
  color: var(--text-0);
  font-weight: 650;
  box-shadow: var(--shadow-xs);
}
.nav-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warning);
}

.topbar-right {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
}

.github-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--button-radius);
  color: var(--text-2);
  transition: all 0.16s var(--ease-out);
}
.github-link:hover { color: var(--text-0); background: var(--bg-hover); }

.config-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 24px;
  flex-shrink: 0;
  font-size: 12.5px;
  color: var(--warn-text);
  background: var(--warn-bg);
  border-bottom: 1px solid var(--warn-border);
}
.config-banner-link {
  margin-left: auto;
  font-weight: 600;
  color: var(--warn-link);
  text-decoration: none;
}
.config-banner-link:hover { text-decoration: underline; }

.content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

@media (max-width: 680px) {
  .topbar { padding: 0 12px; }
  .brand-name { display: none; }
  .nav-link { padding: 0 11px; font-size: 12.5px; }
}
</style>

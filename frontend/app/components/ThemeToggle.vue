<template>
  <button
    type="button"
    class="theme-toggle"
    :aria-label="label"
    :title="label"
    @click="cycleThemeMode"
  >
    <Sun v-if="themeMode === 'light'" :size="15" :stroke-width="1.8" />
    <Moon v-else-if="themeMode === 'dark'" :size="15" :stroke-width="1.8" />
    <Monitor v-else :size="15" :stroke-width="1.8" />
  </button>
</template>

<script setup lang="ts">
import { Sun, Moon, Monitor } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()
const { themeMode, cycleThemeMode } = useTheme()

const label = computed(() => {
  const modeName = themeMode.value === 'light'
    ? t('settings.general.appearanceLight')
    : themeMode.value === 'dark'
      ? t('settings.general.appearanceDark')
      : t('settings.general.appearanceSystem')
  return `${t('settings.general.appearanceLabel')} · ${modeName}`
})
</script>

<style scoped>
.theme-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: all 0.18s var(--ease-out);
  line-height: 1;
}
.theme-toggle:hover {
  color: var(--text-0);
  background: var(--bg-hover);
}
.theme-toggle:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2.5px var(--button-focus);
}
</style>

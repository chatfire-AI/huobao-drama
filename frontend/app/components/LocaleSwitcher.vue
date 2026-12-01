<template>
  <AppMenu v-model:open="open" placement="bottom-end" :min-width="156">
    <template #trigger>
      <button
        type="button"
        class="locale-trigger"
        :class="{ open }"
        :aria-label="t('components.localeSwitcher.label')"
        :title="t('components.localeSwitcher.label')"
      >
        <Languages :size="14" :stroke-width="1.8" />
        <span class="locale-current">{{ currentLabel }}</span>
      </button>
    </template>

    <AppMenuItem
      v-for="l in UI_LOCALES"
      :key="l.value"
      :selected="l.value === locale"
      @click="select(l.value)"
    >
      <span class="locale-item-name">{{ l.label }}</span>
    </AppMenuItem>
  </AppMenu>
</template>

<script setup>
import { ref, computed } from 'vue'
import { Languages } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { UI_LOCALES } from '~/composables/i18n'
import { confirmUnifiedLanguage } from '~/composables/useUnifiedLanguage'

const { t, locale } = useI18n()
const open = ref(false)

const currentLabel = computed(() => UI_LOCALES.find(l => l.value === locale.value)?.label || locale.value)

function select(l) {
  void confirmUnifiedLanguage(l)
  open.value = false
}
</script>

<style scoped>
.locale-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-2);
  font-family: var(--font-body);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.16s var(--ease-out);
  line-height: 1;
}
.locale-trigger:hover,
.locale-trigger.open {
  color: var(--text-0);
  background: var(--bg-hover);
  border-color: var(--border);
}
.locale-trigger:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2.5px var(--button-focus);
}
.locale-current {
  max-width: 88px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.locale-item-name { flex: 1; }
</style>

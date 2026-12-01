import { computed, readonly, ref, watch, type ComputedRef } from 'vue'

export const THEME_STORAGE_KEY = 'huobao:gallery-theme'

export type ThemeMode = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_MODES: ThemeMode[] = ['light', 'dark', 'system']

export function readStoredThemeMode(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY)
    if (v && (THEME_MODES as string[]).includes(v)) return v as ThemeMode
  } catch { /* localStorage 不可用时回退默认 */ }
  return 'light'
}

export function persistThemeMode(mode: ThemeMode) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, mode)
  } catch { /* 忽略持久化失败 */ }
}

const themeMode = ref<ThemeMode>(readStoredThemeMode())
const systemDark = ref(false)

export const resolvedTheme: ComputedRef<ResolvedTheme> = computed(() =>
  themeMode.value === 'system' ? (systemDark.value ? 'dark' : 'light') : themeMode.value,
)

function applyTheme() {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = resolvedTheme.value
  document.documentElement.style.colorScheme = resolvedTheme.value
}

if (typeof window !== 'undefined') {
  const mql = window.matchMedia('(prefers-color-scheme: dark)')
  systemDark.value = mql.matches
  applyTheme()
  mql.addEventListener('change', (e) => {
    systemDark.value = e.matches
    applyTheme()
  })
  watch(themeMode, applyTheme)
}

export function setThemeMode(mode: ThemeMode) {
  themeMode.value = mode
  persistThemeMode(mode)
}

export function cycleThemeMode() {
  const i = THEME_MODES.indexOf(themeMode.value)
  setThemeMode(THEME_MODES[(i + 1) % THEME_MODES.length]!)
}

export function useTheme() {
  return {
    themeMode: readonly(themeMode),
    resolvedTheme,
    setThemeMode,
    cycleThemeMode,
  }
}

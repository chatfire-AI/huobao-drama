<template>
  <div v-if="locked" class="overlay auth-lock-overlay">
    <form class="dialog auth-lock-dialog" @submit.prevent="submitUnlock">
      <div class="dialog-head">
        <div class="auth-lock-icon">
          <Lock :size="16" />
        </div>
        <div>
          <div class="dialog-title">{{ isZh ? '实例访问保护' : 'Access Protected' }}</div>
          <div class="auth-lock-sub">{{ isZh ? '当前服务已启用访问口令，请输入口令解锁工作台' : 'Enter the server access token to unlock Huobao Drama' }}</div>
        </div>
      </div>
      <div class="dialog-body">
        <label class="auth-field">
          <input
            v-model="tokenInput"
            type="password"
            class="input"
            autocomplete="current-password"
            :placeholder="isZh ? '请输入 HUOBAO_ACCESS_TOKEN' : 'Access Token'"
            autofocus
          />
        </label>
        <div v-if="errorMsg" class="auth-error">{{ errorMsg }}</div>
      </div>
      <div class="dialog-foot">
        <button type="submit" class="btn btn-primary" :disabled="submitting || !tokenInput.trim()">
          <Loader2 v-if="submitting" :size="13" class="animate-spin" />
          {{ isZh ? '解锁进入' : 'Unlock' }}
        </button>
      </div>
    </form>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Lock, Loader2 } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { authAPI } from '~/composables/useApi'

const { locale } = useI18n()
const isZh = computed(() => String(locale.value || 'zh').startsWith('zh'))

const locked = ref(false)
const tokenInput = ref('')
const submitting = ref(false)
const errorMsg = ref('')

async function checkAuth() {
  try {
    const st = await authAPI.status()
    locked.value = Boolean(st?.required && !st?.authenticated)
  } catch {
    locked.value = false
  }
}

async function submitUnlock() {
  if (!tokenInput.value.trim() || submitting.value) return
  submitting.value = true
  errorMsg.value = ''
  try {
    await authAPI.login(tokenInput.value.trim())
    locked.value = false
    tokenInput.value = ''
    location.reload()
  } catch (err: any) {
    errorMsg.value = err?.message || (isZh.value ? '口令校验失败' : 'Invalid access token')
  } finally {
    submitting.value = false
  }
}

onMounted(checkAuth)
</script>

<style scoped>
.auth-lock-overlay {
  z-index: 9999;
}
.auth-lock-dialog {
  width: min(420px, calc(100vw - 32px));
}
.auth-lock-icon {
  width: 34px;
  height: 34px;
  border-radius: 10px;
  background: var(--accent-bg);
  color: var(--accent);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.auth-lock-sub {
  font-size: 12px;
  color: var(--text-2);
  margin-top: 2px;
}
.auth-field {
  display: flex;
  flex-direction: column;
}
.auth-error {
  margin-top: 8px;
  font-size: 12px;
  color: var(--error);
}
</style>

<template>
  <section class="card svc-group media-relay-card">
    <div class="svc-group-head">
      <div class="svc-group-heading">
        <span class="svc-group-title">{{ isZh ? '参考媒体云存储临时中转（S3 / R2 / OSS / COS）' : 'Cloud Media Relay (S3 / R2 / OSS / COS)' }}</span>
        <div class="svc-group-sub">
          {{ isZh ? '桌面版或无公网 IP 环境下，自动将本地参考视频/音色按哈希去重上传并签发 2 小时预签名外链，打通全系多模态视频模型' : 'Automatically upload local reference video/audio to S3-compatible storage and sign 2h URLs when running without PUBLIC_BASE_URL' }}
        </div>
      </div>
      <label class="config-switch ml-auto">
        <input type="checkbox" class="sr-only" :checked="form.enabled" @change="form.enabled = !form.enabled" />
        <span class="switch" :class="{ on: form.enabled }"></span>
      </label>
    </div>

    <div class="relay-body">
      <div class="relay-presets">
        <span class="relay-preset-label">{{ isZh ? '厂商模板：' : 'Presets:' }}</span>
        <button type="button" class="btn btn-sm" @click="applyTemplate('r2')">Cloudflare R2</button>
        <button type="button" class="btn btn-sm" @click="applyTemplate('oss')">{{ isZh ? '阿里云 OSS' : 'Aliyun OSS' }}</button>
        <button type="button" class="btn btn-sm" @click="applyTemplate('cos')">{{ isZh ? '腾讯云 COS' : 'Tencent COS' }}</button>
      </div>

      <div class="relay-grid">
        <label class="relay-field">
          <span>Endpoint <b class="req">*</b></span>
          <input v-model="form.endpoint" class="input mono" placeholder="https://<account>.r2.cloudflarestorage.com" />
        </label>
        <label class="relay-field">
          <span>Region</span>
          <input v-model="form.region" class="input mono" placeholder="auto / cn-hangzhou / ap-guangzhou" />
        </label>
        <label class="relay-field">
          <span>Bucket <b class="req">*</b></span>
          <input v-model="form.bucket" class="input mono" placeholder="huobao-relay" />
        </label>
        <label class="relay-field">
          <span>{{ isZh ? '自定义公开域名（可选）' : 'Public Domain (Optional)' }}</span>
          <input v-model="form.public_base_url" class="input mono" :placeholder="isZh ? '留空则自动使用 S3 2小时预签名链接' : 'Leave blank to use 2h S3 presigned URLs'" />
        </label>
        <label class="relay-field">
          <span>AccessKey ID <b class="req">*</b></span>
          <input v-model="form.access_key_id" class="input mono" placeholder="AKIA..." />
        </label>
        <label class="relay-field">
          <span>Secret Access Key <b class="req">*</b></span>
          <input
            v-model="form.secret_access_key"
            type="password"
            class="input mono"
            :placeholder="secretMasked ? `${secretMasked} (${isZh ? '留空保持不变' : 'Keep existing'})` : 'Secret Key'"
          />
        </label>
      </div>

      <div v-if="probeResult" class="relay-probe" :class="probeResult.ok ? 'is-ok' : 'is-err'">
        <span>{{ probeResult.message }}</span>
      </div>

      <div class="relay-foot">
        <span class="relay-hint">
          {{ isZh ? '建议为目标 Bucket 配置前缀 huobao-relay/ 1 天自动过期的生命周期规则，零存储负担。' : 'Tip: Set a 1-day lifecycle expiration rule on prefix huobao-relay/ in your bucket.' }}
        </span>
        <div class="relay-actions">
          <button type="button" class="btn btn-sm" :disabled="testing || saving" @click="testConnection">
            <Loader2 v-if="testing" :size="12" class="animate-spin" />
            {{ isZh ? '测试连通性' : 'Test Relay' }}
          </button>
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="saveConfig">
            <Loader2 v-if="saving" :size="12" class="animate-spin" />
            {{ isZh ? '保存中转配置' : 'Save' }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { Loader2 } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { useI18n } from 'vue-i18n'
import { storageAPI } from '~/composables/useApi'
import { toastError } from '~/composables/useToast'

const { locale } = useI18n()
const isZh = computed(() => String(locale.value || 'zh').startsWith('zh'))

const saving = ref(false)
const testing = ref(false)
const secretMasked = ref('')
const probeResult = ref<{ ok: boolean; message: string } | null>(null)

const form = reactive({
  enabled: false,
  endpoint: '',
  region: 'auto',
  bucket: '',
  access_key_id: '',
  secret_access_key: '',
  public_base_url: '',
})

function applyTemplate(kind: 'r2' | 'oss' | 'cos') {
  if (kind === 'r2') {
    form.endpoint = 'https://<AccountId>.r2.cloudflarestorage.com'
    form.region = 'auto'
  } else if (kind === 'oss') {
    form.endpoint = 'https://oss-cn-hangzhou.aliyuncs.com'
    form.region = 'cn-hangzhou'
  } else {
    form.endpoint = 'https://cos.ap-guangzhou.myqcloud.com'
    form.region = 'ap-guangzhou'
  }
}

async function loadRelay() {
  try {
    const data = await storageAPI.getRelay()
    if (!data) return
    form.enabled = Boolean(data.enabled)
    form.endpoint = data.endpoint || ''
    form.region = data.region || 'auto'
    form.bucket = data.bucket || ''
    form.access_key_id = data.access_key_id || ''
    form.secret_access_key = ''
    form.public_base_url = data.public_base_url || ''
    secretMasked.value = data.secret_key_masked || ''
  } catch {}
}

async function testConnection() {
  testing.value = true
  probeResult.value = null
  try {
    const res = await storageAPI.testRelay({ ...form })
    probeResult.value = res
    if (res.ok) toast.success(res.message)
    else toast.warning(res.message)
  } catch (err) {
    toastError(err)
  } finally {
    testing.value = false
  }
}

async function saveConfig() {
  saving.value = true
  try {
    const saved = await storageAPI.saveRelay({ ...form })
    form.secret_access_key = ''
    secretMasked.value = saved?.secret_key_masked || secretMasked.value
    toast.success(isZh.value ? '云存储临时中转配置已保存' : 'Cloud media relay saved')
  } catch (err) {
    toastError(err)
  } finally {
    saving.value = false
  }
}

onMounted(loadRelay)
</script>

<style scoped>
.media-relay-card {
  margin-top: 14px;
}
.relay-body {
  padding: 14px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.relay-presets {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.relay-preset-label {
  font-size: 12px;
  color: var(--text-2);
}
.relay-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
}
.relay-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text-1);
}
.req {
  color: var(--error);
}
.relay-probe {
  padding: 8px 12px;
  border-radius: var(--radius);
  font-size: 12px;
  border: 1px solid var(--border);
}
.relay-probe.is-ok {
  color: var(--success);
  background: var(--success-bg);
}
.relay-probe.is-err {
  color: var(--error);
  background: var(--error-bg);
}
.relay-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}
.relay-hint {
  font-size: 11.5px;
  color: var(--text-3);
}
.relay-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}
@media (max-width: 720px) {
  .relay-grid {
    grid-template-columns: 1fr;
  }
}
</style>

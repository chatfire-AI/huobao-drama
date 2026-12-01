import { toast } from 'vue-sonner'
import { api } from './useApi'
import { toastError } from './useToast'
import { formatCostPair } from './useFiremuxPricing'
import { i18n } from './i18n'

const STEP_LABELS: Record<string, Record<string, string>> = {
  zh: {
    initializing: '正在连接模型…',
    reading_script: '正在读取剧本内容…',
    saving_script: '正在保存格式化剧本…',
    reading_assets: '正在读取已有资产数据…',
    saving_characters: '正在合并保存角色…',
    saving_scenes: '正在合并保存场景…',
    saving_props: '正在合并保存关键道具…',
    reading_storyboard_context: '正在读取剧本与资产上下文…',
    saving_storyboards: '正在分批保存分镜序列…',
    updating_storyboard: '正在更新分镜提示词…',
  },
  en: {
    initializing: 'Connecting to model…',
    reading_script: 'Reading script…',
    saving_script: 'Saving screenplay…',
    reading_assets: 'Reading existing assets…',
    saving_characters: 'Saving characters…',
    saving_scenes: 'Saving scenes…',
    saving_props: 'Saving props…',
    reading_storyboard_context: 'Reading storyboard context…',
    saving_storyboards: 'Saving storyboard batch…',
    updating_storyboard: 'Updating storyboard prompt…',
  },
}

function formatStepLabel(step: string, shotCount?: number): string {
  const lang = String(i18n.global.locale.value || 'zh').startsWith('zh') ? 'zh' : 'en'
  const dict = STEP_LABELS[lang] || STEP_LABELS.en
  const base = dict[step] || step
  if (step === 'saving_storyboards' && shotCount) {
    return lang === 'zh' ? `${base}（本批 ${shotCount} 镜）` : `${base} (${shotCount} shots)`
  }
  return base
}

export function useAgent() {
  const running = ref(false)
  const runningType = ref<string | null>(null)
  const stepLabel = ref<string>('')
  let activeController: AbortController | null = null

  function abort() {
    if (activeController) {
      activeController.abort()
      activeController = null
    }
  }

  async function runStream(
    type: string,
    payload: Record<string, any>,
    onProgressRefresh?: () => void,
  ): Promise<{ ok: boolean; cost?: any }> {
    activeController = new AbortController()
    const resp = await fetch(`/api/v1/agent/${type}/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: activeController.signal,
    })

    if (!resp.ok || !resp.body) {
      let errMsg = `HTTP ${resp.status}`
      try {
        const errJson = await resp.json()
        errMsg = errJson?.message || errMsg
      } catch {}
      throw new Error(errMsg)
    }

    const reader = resp.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let finishedOk = false
    let finalCost: any = null

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        boundary = buffer.indexOf('\n\n')

        let eventName = 'message'
        let dataLines: string[] = []
        for (const line of rawEvent.split('\n')) {
          if (line.startsWith('event:')) eventName = line.slice(6).trim()
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
        }
        const rawData = dataLines.join('\n')
        if (!rawData || eventName === 'ping') continue

        let parsed: any = null
        try { parsed = JSON.parse(rawData) } catch { continue }

        if (eventName === 'start' && parsed?.step) {
          stepLabel.value = formatStepLabel(parsed.step)
        } else if (eventName === 'tool-call' && parsed?.step) {
          stepLabel.value = formatStepLabel(parsed.step, parsed.shotCount)
        } else if (eventName === 'tool-result') {
          if (parsed?.refreshHint) onProgressRefresh?.()
        } else if (eventName === 'error') {
          throw new Error(parsed?.message || 'Agent 执行失败')
        } else if (eventName === 'done') {
          finishedOk = true
          if (parsed?.cost) finalCost = parsed.cost
        }
      }
    }

    return { ok: finishedOk, cost: finalCost }
  }

  async function run(
    type: string,
    msg: string,
    dramaId: number,
    episodeId: number,
    onDone?: () => void,
    model?: string,
    configId?: number,
    onProgressRefresh?: () => void,
  ) {
    if (running.value) {
      toast.warning(i18n.global.t('composables.agent.busy'))
      return
    }
    running.value = true
    runningType.value = type
    stepLabel.value = formatStepLabel('initializing')
    const payload = {
      message: msg,
      drama_id: dramaId,
      episode_id: episodeId,
      model: model || undefined,
      config_id: configId || undefined,
    }
    try {
      let cost: any = null
      try {
        const res = await runStream(type, payload, onProgressRefresh)
        cost = res?.cost || null
      } catch (streamErr: any) {
        if (streamErr?.name === 'AbortError') return
        // 若流式端点在极个别代理环境不支持，平滑降级至传统 /chat
        if (/HTTP 404|ReadableStream/i.test(String(streamErr?.message || ''))) {
          const res = await api.post<any>(`/agent/${type}/chat`, payload)
          cost = res?.cost || null
        } else {
          throw streamErr
        }
      }
      if (cost && typeof cost.cost_usd === 'number' && cost.cost_usd > 0) {
        const tok = cost.usage?.total_tokens
        const tokText = tok ? `${(tok / 1000).toFixed(1)}K tok · ` : ''
        toast.success(`${i18n.global.t('composables.agent.done')} · Firemux ${tokText}${formatCostPair(cost.cost_usd, cost.cost_cny, cost.exchange_rate)}`)
      } else {
        toast.success(i18n.global.t('composables.agent.done'))
      }
      onDone?.()
    } catch (err: any) {
      if (err?.name !== 'AbortError') toastError(err)
    } finally {
      activeController = null
      running.value = false
      runningType.value = null
      stepLabel.value = ''
    }
  }

  return { running, runningType, stepLabel, abort, run }
}

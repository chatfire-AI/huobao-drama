import { toast } from 'vue-sonner'
import { api } from './useApi'
import { mapError, toastError } from './useToast'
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
    saving_final_prompt: '正在保存提示词…',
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
    saving_final_prompt: 'Saving prompt…',
  },
  ja: {
    initializing: 'モデルに接続中…',
    reading_script: '脚本を読み込み中…',
    saving_script: '整形済み脚本を保存中…',
    reading_assets: '既存アセットを読み込み中…',
    saving_characters: 'キャラクターを保存中…',
    saving_scenes: 'シーンを保存中…',
    saving_props: '小道具を保存中…',
    reading_storyboard_context: '脚本とアセット情報を読み込み中…',
    saving_storyboards: '絵コンテをバッチ保存中…',
    updating_storyboard: '絵コンテプロンプトを更新中…',
    saving_final_prompt: 'プロンプトを保存中…',
  },
  ko: {
    initializing: '모델에 연결 중…',
    reading_script: '대본을 읽는 중…',
    saving_script: '정리된 대본을 저장 중…',
    reading_assets: '기존 에셋을 읽는 중…',
    saving_characters: '캐릭터를 저장 중…',
    saving_scenes: '장면을 저장 중…',
    saving_props: '소품을 저장 중…',
    reading_storyboard_context: '대본과 에셋 컨텍스트를 읽는 중…',
    saving_storyboards: '스토리보드를 배치 저장 중…',
    updating_storyboard: '스토리보드 프롬프트를 업데이트 중…',
    saving_final_prompt: '프롬프트를 저장 중…',
  },
}

function resolveLangBucket(): 'zh' | 'en' | 'ja' | 'ko' {
  const raw = String(i18n.global.locale.value || 'zh').toLowerCase()
  if (raw.startsWith('zh')) return 'zh'
  if (raw.startsWith('ja')) return 'ja'
  if (raw.startsWith('ko')) return 'ko'
  return 'en'
}

function formatStepLabel(step: string, shotCount?: number): string {
  const lang = resolveLangBucket()
  const dict = STEP_LABELS[lang] || STEP_LABELS.en
  const base = dict[step] || step
  if (step === 'saving_storyboards' && shotCount) {
    if (lang === 'zh') return `${base}（本批 ${shotCount} 镜）`
    if (lang === 'ja') return `${base}（${shotCount} カット）`
    if (lang === 'ko') return `${base}(${shotCount}컷)`
    return `${base} (${shotCount} shots)`
  }
  return base
}

interface AgentStreamError extends Error {
  partialSaved?: boolean
}

function makeStreamError(message: string, partialSaved = false): AgentStreamError {
  const err = new Error(message) as AgentStreamError
  err.partialSaved = partialSaved
  return err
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
    onProgressRefresh?: () => unknown,
  ): Promise<{ ok: boolean; cost?: any; partialSaved?: boolean }> {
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
    let mutated = false

    const handleRawEvent = (rawEvent: string) => {
      let eventName = 'message'
      const dataLines: string[] = []
      for (const line of rawEvent.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
      }
      const rawData = dataLines.join('\n')
      if (!rawData || eventName === 'ping') return

      let parsed: any = null
      try { parsed = JSON.parse(rawData) } catch { return }

      if (eventName === 'start' && parsed?.step) {
        stepLabel.value = formatStepLabel(parsed.step)
      } else if (eventName === 'tool-call' && parsed?.step) {
        stepLabel.value = formatStepLabel(parsed.step, parsed.shotCount)
      } else if (eventName === 'tool-result') {
        if (parsed?.refreshHint) {
          mutated = true
          void onProgressRefresh?.()
        }
      } else if (eventName === 'error') {
        throw makeStreamError(
          parsed?.message || 'Agent 执行失败',
          Boolean(parsed?.partialSaved || mutated),
        )
      } else if (eventName === 'done') {
        finishedOk = true
        if (parsed?.partialSaved) mutated = true
        if (parsed?.cost) finalCost = parsed.cost
      }
    }

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let boundary = buffer.indexOf('\n\n')
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        boundary = buffer.indexOf('\n\n')
        handleRawEvent(rawEvent)
      }
    }

    buffer += decoder.decode()
    if (buffer.trim()) {
      handleRawEvent(buffer.trim())
    }

    // 流连接在收到 done 事件前意外断开（如反代/网络超时断流）：绝不能静默当成成功
    if (!finishedOk) {
      throw makeStreamError(i18n.global.t('composables.agent.streamInterrupted'), mutated)
    }

    return { ok: true, cost: finalCost, partialSaved: mutated }
  }

  async function run(
    type: string,
    msg: string,
    dramaId: number,
    episodeId: number,
    onDone?: () => unknown,
    model?: string,
    configId?: number,
    onProgressRefresh?: () => unknown,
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
      await Promise.resolve(onDone?.())
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        // 即使后续轮次超时/断流，前序工具调用可能已落库：立即刷新页面数据，避免「已拆好却不显示、必须 F5」
        if (onProgressRefresh) {
          try { await Promise.resolve(onProgressRefresh()) } catch {}
        }
        if (err?.partialSaved) {
          toast.warning(
            i18n.global.t('composables.agent.partialSavedError', { reason: mapError(err) }),
            { duration: 7000 },
          )
        } else {
          toastError(err)
        }
      }
    } finally {
      activeController = null
      running.value = false
      runningType.value = null
      stepLabel.value = ''
    }
  }

  return { running, runningType, stepLabel, abort, run }
}

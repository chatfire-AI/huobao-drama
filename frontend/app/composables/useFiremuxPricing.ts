import { ref } from 'vue'
import { aiConfigAPI } from './useApi'

export interface FiremuxPricingModel {
  name: string
  full_name: string
  service_type: 'text' | 'image' | 'video'
  factory: string
  billing_type: string
  price_unit: string
  discount_rate: number
  price: number | null
  input_price: number | null
  output_price: number | null
  pricing_config: Record<string, any> | null
}

export interface FiremuxPricingCatalog {
  exchange_rate: number
  source: string
  updated_at: string
  models: Record<string, FiremuxPricingModel>
}

export interface FiremuxEstimate {
  usd: number
  cny: number
  label: string
  breakdown: string
}

const FIREMUX_URL_RE = /^https?:\/\/api\.firemux\.(cn|com)(?:[:/]|$)/i

const catalog = ref<FiremuxPricingCatalog | null>(null)
const lowerIndex = ref<Record<string, FiremuxPricingModel>>({})
let loadPromise: Promise<void> | null = null

export function isFiremuxUrl(url?: string | null): boolean {
  return !!url && FIREMUX_URL_RE.test(String(url).trim())
}

export function isFiremuxConfig(cfg?: { is_firemux?: boolean; base_url?: string; baseUrl?: string } | null): boolean {
  if (!cfg) return false
  return Boolean(cfg.is_firemux) || isFiremuxUrl(cfg.base_url || cfg.baseUrl)
}

export async function ensureFiremuxPricing(baseUrl?: string) {
  if (catalog.value) return
  if (loadPromise) return loadPromise
  loadPromise = (async () => {
    try {
      const data = await aiConfigAPI.firemuxPricing(baseUrl)
      if (data && data.models) {
        catalog.value = data
        const idx: Record<string, FiremuxPricingModel> = {}
        for (const [k, v] of Object.entries(data.models as Record<string, FiremuxPricingModel>)) {
          idx[k.toLowerCase()] = v
        }
        lowerIndex.value = idx
      }
    } catch {
      // 忽略拉取失败，不阻塞主界面
    } finally {
      loadPromise = null
    }
  })()
  return loadPromise
}

export function getFiremuxModelSpec(model?: string | null): FiremuxPricingModel | null {
  if (!model) return null
  const clean = String(model).trim().replace(/^models\//, '').toLowerCase()
  return lowerIndex.value[clean] || null
}

function lookupCI(obj: Record<string, any> | undefined, key: string): number | null {
  if (!obj || typeof obj !== 'object') return null
  const target = key.toLowerCase()
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === target) {
      const n = Number(v)
      if (Number.isFinite(n)) return n
    }
  }
  return null
}

function resolveSeedancePixels(resolution?: string | null, aspectRatio?: string | null) {
  const res = (resolution || '720p').toLowerCase()
  const ratio = (aspectRatio || '16:9').trim()
  switch (ratio) {
    case '9:16':
      return res === '1080p' ? { width: 1080, height: 1920 } : res === '480p' ? { width: 480, height: 854 } : { width: 720, height: 1280 }
    case '1:1':
      return res === '1080p' ? { width: 1080, height: 1080 } : res === '480p' ? { width: 480, height: 480 } : { width: 720, height: 720 }
    case '4:3':
      return res === '1080p' ? { width: 1440, height: 1080 } : res === '480p' ? { width: 640, height: 480 } : { width: 960, height: 720 }
    case '3:4':
      return res === '1080p' ? { width: 1080, height: 1440 } : res === '480p' ? { width: 480, height: 640 } : { width: 720, height: 960 }
    case '21:9':
      return res === '1080p' ? { width: 2520, height: 1080 } : res === '480p' ? { width: 1120, height: 480 } : { width: 1680, height: 720 }
    case '16:9':
    default:
      return res === '1080p' ? { width: 1920, height: 1080 } : res === '480p' ? { width: 854, height: 480 } : { width: 1280, height: 720 }
  }
}

function normalizeBillingRes(model: string, resolution?: string | null): string {
  const m = model.toLowerCase()
  const r = (resolution || '720p').toLowerCase()
  if (m.startsWith('magi-2')) {
    return '1080p'
  }
  if (m === 'minimax-h3-fire') {
    if (r === '480p') return '480P'
    if (r === '1080p') return '1080P'
    if (r === '2k') return '2K'
    return '768P'
  }
  if (m.startsWith('minimax-h3-max') || m.startsWith('minimax-h3-lite') || m.startsWith('minimax-h3-highspeed')) {
    return r === '480p' ? '480P' : '768P'
  }
  if (m.startsWith('minimax-h3')) {
    return (r === '2k' || r === '1080p') ? '2K' : '768P'
  }
  if (m.startsWith('wan3.0-video') || m.startsWith('happywan')) {
    return r === '480p' ? '480P' : r === '1080p' ? '1080P' : '720P'
  }
  if (m.startsWith('doubao-seedance-2-5')) {
    return r === '480p' ? '480p' : r === '1080p' ? '1080p' : '720p'
  }
  return r === '480p' ? '480p' : '720p'
}

export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return '$0.00'
  if (usd < 0.01) return `$${usd.toFixed(4)}`
  if (usd < 0.1) return `$${usd.toFixed(3)}`
  return `$${usd.toFixed(2)}`
}

export function formatCny(cny: number): string {
  if (!Number.isFinite(cny) || cny <= 0) return '¥0.00'
  if (cny < 0.01) return `¥${cny.toFixed(4)}`
  return `¥${cny.toFixed(2)}`
}

export function formatCostPair(usd: number, cny?: number, rate?: number): string {
  const r = rate || catalog.value?.exchange_rate || 6.7
  const effectiveCny = typeof cny === 'number' && Number.isFinite(cny) ? cny : usd * r
  return `${formatUsd(usd)} (≈${formatCny(effectiveCny)})`
}

export function formatFiremuxUnitBadge(model?: string | null): string {
  const spec = getFiremuxModelSpec(model)
  if (!spec) return ''
  const discount = spec.discount_rate || 1
  if (spec.service_type === 'text') {
    const inp = (spec.input_price ?? 0) * discount
    const out = (spec.output_price ?? 0) * discount
    if (!inp && !out) return ''
    return `$${inp < 1 ? inp.toFixed(2) : inp.toFixed(1)}/$${out < 1 ? out.toFixed(2) : out.toFixed(1)} /1M`
  }
  if (spec.service_type === 'image') {
    const cfg = spec.pricing_config || {}
    if (cfg.billingMode === 'matrix_unit' && cfg.prices) {
      const unit = lookupCI(cfg.prices, String(cfg.defaults?.quality || 'medium')) ?? spec.price ?? 0
      return `${formatUsd(unit * discount)}/张`
    }
    if (spec.price) return `${formatUsd(spec.price * discount)}/张`
    return ''
  }
  if (spec.service_type === 'video') {
    const cfg = spec.pricing_config || {}
    if (spec.billing_type === 'separated' && spec.price_unit === 'token' && spec.output_price) {
      const { width, height } = resolveSeedancePixels('720p', '16:9')
      const tokensPerSec = (width * height * Number(cfg.defaultFps || 24)) / 1024
      const perSec = (tokensPerSec / 1_000_000) * spec.output_price * discount
      return `~${formatUsd(perSec)}/s`
    }
    if (cfg.billingMode === 'unit' && typeof cfg.unitPrice === 'number' && cfg.unitPrice > 0) {
      return `${formatUsd(cfg.unitPrice * discount)}/s`
    }
    const table = cfg.resolutionPricing || cfg.prices
    const perSec = lookupCI(table, String(cfg.defaultResolution || '720P')) ?? spec.price ?? 0
    if (perSec > 0) return `${formatUsd(perSec * discount)}/s`
  }
  return ''
}

export function estimateFiremuxImageCost(
  cfg: { is_firemux?: boolean; base_url?: string } | null | undefined,
  model?: string | null,
  count = 1,
): FiremuxEstimate | null {
  if (!isFiremuxConfig(cfg) || !model) return null
  const spec = getFiremuxModelSpec(model)
  if (!spec) return null
  const discount = spec.discount_rate || 1
  const cfgPricing = spec.pricing_config || {}
  const rawRate = Number(cfgPricing.conversionRate)
  const rate = Number.isFinite(rawRate) && rawRate > 1 ? rawRate : (catalog.value?.exchange_rate || 6.7)
  let unit = spec.price ?? 0
  if (cfgPricing.billingMode === 'matrix_unit' && cfgPricing.prices) {
    unit = lookupCI(cfgPricing.prices, String(cfgPricing.defaults?.quality || 'medium')) ?? unit
  } else if (cfgPricing.sizePricing) {
    unit = lookupCI(cfgPricing.sizePricing, String(cfgPricing.defaults?.size || '2K')) ?? unit
  }
  const usd = unit * Math.max(1, count) * discount
  const cny = usd * rate
  return {
    usd,
    cny,
    label: formatCostPair(usd, cny, rate),
    breakdown: `${count} 张 × ${formatUsd(unit * discount)}/张`,
  }
}

export function estimateFiremuxVideoCost(
  cfg: { is_firemux?: boolean; base_url?: string } | null | undefined,
  model: string | null | undefined,
  opts: { duration?: number; resolution?: string; aspectRatio?: string; hasVideoInput?: boolean },
): FiremuxEstimate | null {
  if (!isFiremuxConfig(cfg) || !model) return null
  const spec = getFiremuxModelSpec(model)
  if (!spec) return null
  const discount = spec.discount_rate || 1
  const pcfg = spec.pricing_config || {}
  const rawRate = Number(pcfg.conversionRate)
  const rate = Number.isFinite(rawRate) && rawRate > 1 ? rawRate : (catalog.value?.exchange_rate || 6.7)
  const billingRes = normalizeBillingRes(spec.name, opts.resolution || pcfg.defaultResolution)
  const durationSec = Math.max(1, Math.ceil(Number(opts.duration || 5)))

  if (spec.billing_type === 'separated' && spec.price_unit === 'token') {
    const perM = (opts.hasVideoInput && typeof pcfg.inputVideoOutputPrice === 'number')
      ? pcfg.inputVideoOutputPrice
      : (spec.output_price ?? 0)
    const fps = Number(pcfg.defaultFps || 24)
    const { width, height } = resolveSeedancePixels(billingRes, opts.aspectRatio)
    const tokens = Math.round((width * height * fps * durationSec) / 1024)
    const usd = (tokens / 1_000_000) * perM * discount
    const cny = usd * rate
    return {
      usd,
      cny,
      label: formatCostPair(usd, cny, rate),
      breakdown: `${durationSec}s · ${billingRes} · ${(tokens / 1000).toFixed(0)}K tok`,
    }
  }

  const table = pcfg.resolutionPricing || pcfg.prices
  const unitPerSec = pcfg.billingMode === 'unit' && typeof pcfg.unitPrice === 'number' ? pcfg.unitPrice : null
  const perSec = unitPerSec
    ?? lookupCI(table, billingRes)
    ?? lookupCI(table, String(pcfg.defaultResolution || '720P'))
    ?? (spec.price ?? 0)
  const usd = perSec * durationSec * discount
  const cny = usd * rate
  return {
    usd,
    cny,
    label: formatCostPair(usd, cny, rate),
    breakdown: `${durationSec}s × ${billingRes} × ${formatUsd(perSec * discount)}/s`,
  }
}

export function useFiremuxPricing() {
  return {
    catalog,
    ensureFiremuxPricing,
    isFiremuxConfig,
    isFiremuxUrl,
    getFiremuxModelSpec,
    formatFiremuxUnitBadge,
    formatUsd,
    formatCny,
    formatCostPair,
    estimateFiremuxImageCost,
    estimateFiremuxVideoCost,
  }
}

/**
 * Firemux 价格目录与调用费用计算服务
 *
 * - 当 AI 服务配置的 base_url 指向 Firemux 网关（api.firemux.cn / api.firemux.com）时，
 *   自动拉取并缓存 Firemux 公开模型目录价格（/sys/model/page），离线/超时回退至内置快照。
 * - 支持文本（Token）、图片（按张 / 质量档 / Token）、视频（按秒+分辨率 / Seedance 双档视频 Token）计费计算。
 */

export type PricingServiceType = 'text' | 'image' | 'video'

export interface FiremuxModelPricing {
  name: string
  fullName: string
  serviceType: PricingServiceType
  factory: string
  billingType: string
  priceUnit: string
  currency: string
  discountRate: number
  price: number | null
  inputPrice: number | null
  outputPrice: number | null
  pricingConfig: Record<string, any> | null
}

export interface FiremuxCostUsage {
  input_tokens?: number
  output_tokens?: number
  cached_input_tokens?: number
  total_tokens?: number
  duration?: number
  resolution?: string
  count?: number
}

export interface FiremuxCostResult {
  provider: 'firemux'
  model: string
  service_type: PricingServiceType
  currency: 'USD'
  cost_usd: number
  cost_cny: number
  exchange_rate: number
  estimated: boolean
  billing_mode: 'token' | 'image' | 'second' | 'video_token' | 'header'
  breakdown: string
  usage?: FiremuxCostUsage
}

export const DEFAULT_CNY_RATE = 6.7
const CACHE_TTL_MS = 30 * 60 * 1000
const FIREMUX_HOST_RE = /^https?:\/\/api\.firemux\.(cn|com)(?:[:/]|$)/i

export function isFiremuxBaseUrl(baseUrl?: string | null): boolean {
  if (!baseUrl) return false
  return FIREMUX_HOST_RE.test(String(baseUrl).trim())
}

export function extractFiremuxOrigin(baseUrl?: string | null): string | null {
  if (!isFiremuxBaseUrl(baseUrl)) return null
  try {
    const u = new URL(String(baseUrl).trim())
    return `${u.protocol}//${u.host}`
  } catch {
    return null
  }
}

function roundUsd(v: number): number {
  if (!Number.isFinite(v) || v < 0) return 0
  return Math.round(v * 1_000_000) / 1_000_000
}

function roundCny(v: number): number {
  if (!Number.isFinite(v) || v < 0) return 0
  return Math.round(v * 10_000) / 10_000
}

/** 内置 Firemux 价格快照（兜底使用，与线上 /sys/model/page 同步时以线上为准） */
const FALLBACK_CATALOG: Record<string, FiremuxModelPricing> = {
  // === Video ===
  'doubao-seedance-2-5-flash-261115': {
    name: 'doubao-seedance-2-5-flash-261115', fullName: 'Doubao Seedance 2.5 Flash', serviceType: 'video', factory: 'volcengine',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: null, inputPrice: null, outputPrice: 6.86567164,
    pricingConfig: { conversionRate: 6.7, inputVideoOutputPrice: 4.17910448, maxDuration: 30, defaultFps: 24, defaultResolution: '720p', pricingBasis: 'official_video_token_dual_tier' },
  },
  'doubao-seedance-2-5-260628': {
    name: 'doubao-seedance-2-5-260628', fullName: 'Doubao Seedance 2.5', serviceType: 'video', factory: 'volcengine',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: null, inputPrice: null, outputPrice: 10.44776119,
    pricingConfig: { conversionRate: 6.7, inputVideoOutputPrice: 6.26865672, maxDuration: 30, defaultFps: 24, defaultResolution: '720p', pricingBasis: 'official_video_token_dual_tier' },
  },
  'doubao-seedance-2-0-mini-260615': {
    name: 'doubao-seedance-2-0-mini-260615', fullName: 'Doubao Seedance 2.0 Mini', serviceType: 'video', factory: 'volcengine',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: null, inputPrice: null, outputPrice: 3.43283582,
    pricingConfig: { conversionRate: 6.7, inputVideoOutputPrice: 2.08955224, maxDuration: 15, defaultFps: 24, defaultResolution: '720p', pricingBasis: 'official_video_token_dual_tier' },
  },
  'doubao-seedance-2-0-fast-260128': {
    name: 'doubao-seedance-2-0-fast-260128', fullName: 'Doubao Seedance 2.0 Fast', serviceType: 'video', factory: 'volcengine',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: null, inputPrice: null, outputPrice: 5.52238806,
    pricingConfig: { conversionRate: 6.7, inputVideoOutputPrice: 3.28358209, maxDuration: 15, defaultFps: 24, defaultResolution: '720p', pricingBasis: 'official_video_token_dual_tier' },
  },
  'doubao-seedance-2-0-260128': {
    name: 'doubao-seedance-2-0-260128', fullName: 'Doubao Seedance 2.0', serviceType: 'video', factory: 'volcengine',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: null, inputPrice: null, outputPrice: 6.86567164,
    pricingConfig: { conversionRate: 6.7, inputVideoOutputPrice: 4.17910448, maxDuration: 15, defaultFps: 24, defaultResolution: '720p', pricingBasis: 'official_video_token_dual_tier' },
  },
  'MiniMax-H3-Max': {
    name: 'MiniMax-H3-Max', fullName: 'MiniMax H3 Max', serviceType: 'video', factory: 'minimax',
    billingType: 'specs', priceUnit: 'second', currency: 'USD', discountRate: 0.9,
    price: 0.08, inputPrice: null, outputPrice: null,
    pricingConfig: {
      defaultResolution: '768P', resolutionPricing: { '480P': 0.05, '768P': 0.08 },
      inputVideoPrices: { '480P': 0.056, '768P': 0.155 }, maxInputVideoDuration: 15,
      freeInputImageCount: 2, extraInputImagePrice: 0.075,
    },
  },
  'MiniMax-H3': {
    name: 'MiniMax-H3', fullName: 'MiniMax H3', serviceType: 'video', factory: 'minimax',
    billingType: 'specs', priceUnit: 'second', currency: 'USD', discountRate: 0.9,
    price: 0.08, inputPrice: null, outputPrice: null,
    pricingConfig: {
      defaultResolution: '768P', prices: { '768P': 0.08, '2K': 0.13 }, billingMode: 'matrix_unit', rounding: 'ceil',
      inputVideoPriceMultiplier: 1.0, maxInputVideoDuration: 15, freeInputImageCount: 5, extraInputImagePrice: 0.03,
    },
  },
  'MiniMax-H3-Fire': {
    name: 'MiniMax-H3-Fire', fullName: 'MiniMax H3 Fire', serviceType: 'video', factory: 'minimax',
    billingType: 'specs', priceUnit: 'second', currency: 'USD', discountRate: 0.4,
    price: 0.08, inputPrice: null, outputPrice: null,
    pricingConfig: {
      defaultResolution: '768P', prices: { '480P': 0.05, '768P': 0.08, '1080P': 0.11, '2K': 0.13 },
      billingMode: 'matrix_unit', rounding: 'ceil', maxDuration: 30,
      inputVideoPriceMultiplier: 1.0, maxInputVideoDuration: 15, freeInputImageCount: 5, extraInputImagePrice: 0.03,
    },
  },
  'wan3.0-video': {
    name: 'wan3.0-video', fullName: 'Wan 3.0 Video', serviceType: 'video', factory: 'qwen',
    billingType: 'specs', priceUnit: 'second', currency: 'USD', discountRate: 0.7,
    price: 0.1, inputPrice: null, outputPrice: null,
    pricingConfig: {
      defaultResolution: '1080P', prices: { '480p': 0.05, '720p': 0.1, '1080p': 0.2 }, billingMode: 'matrix_unit', rounding: 'ceil',
      maxDuration: 30, inputVideoPriceMultiplier: 1.0, maxInputVideoDuration: 15,
    },
  },
  'wan3.0-video-prime': {
    name: 'wan3.0-video-prime', fullName: 'Wan 3.0 Video Prime', serviceType: 'video', factory: 'qwen',
    billingType: 'specs', priceUnit: 'second', currency: 'USD', discountRate: 0.8,
    price: 0.07, inputPrice: null, outputPrice: null,
    pricingConfig: {
      defaultResolution: '1080P', prices: { '480P': 0.07, '720P': 0.14, '1080P': 0.28 }, billingMode: 'matrix_unit', rounding: 'ceil',
      maxDuration: 30, inputVideoPriceMultiplier: 1.0, maxInputVideoDuration: 15,
    },
  },
  'happywan': {
    name: 'happywan', fullName: 'HappyWan', serviceType: 'video', factory: 'qwen',
    billingType: 'specs', priceUnit: 'second', currency: 'USD', discountRate: 1,
    price: 0.1, inputPrice: null, outputPrice: null,
    pricingConfig: {
      defaultResolution: '1080P', prices: { '480P': 0.05, '720P': 0.1, '1080P': 0.2 }, billingMode: 'matrix_unit', rounding: 'ceil',
      maxDuration: 45, inputVideoPriceMultiplier: 1.0, maxInputVideoDuration: 45,
    },
  },
  'happywan-prime': {
    name: 'happywan-prime', fullName: 'HappyWan Prime', serviceType: 'video', factory: 'qwen',
    billingType: 'specs', priceUnit: 'second', currency: 'USD', discountRate: 1,
    price: 0.14, inputPrice: null, outputPrice: null,
    pricingConfig: {
      defaultResolution: '1080P', prices: { '480P': 0.07, '720P': 0.14, '1080P': 0.28 }, billingMode: 'matrix_unit', rounding: 'ceil',
      maxDuration: 45, inputVideoPriceMultiplier: 0.6, maxInputVideoDuration: 45,
    },
  },
  'magi-2': {
    name: 'magi-2', fullName: 'MAGI-2', serviceType: 'video', factory: 'sandai',
    billingType: 'specs', priceUnit: 'second', currency: 'USD', discountRate: 1,
    price: 0.09, inputPrice: null, outputPrice: null,
    pricingConfig: {
      billingMode: 'unit', unitField: 'duration', unitSize: 1, rounding: 'ceil', unitPrice: 0.09,
      defaultResolution: '1080p', maxDuration: 30,
    },
  },

  // === Image ===
  'gpt-image-2.6-sunburst': {
    name: 'gpt-image-2.6-sunburst', fullName: 'GPT Image 2.6 Sunburst', serviceType: 'image', factory: 'openai',
    billingType: 'specs', priceUnit: 'image', currency: 'USD', discountRate: 0.85,
    price: 0.02, inputPrice: null, outputPrice: null,
    pricingConfig: { billingMode: 'matrix_unit', defaults: { n: 1, quality: 'medium' }, prices: { low: 0.02, medium: 0.08, auto: 0.08, high: 0.22, xhigh: 0.3, max: 0.35 } },
  },
  'gpt-image-2.6-flare': {
    name: 'gpt-image-2.6-flare', fullName: 'GPT Image 2.6 Flare', serviceType: 'image', factory: 'openai',
    billingType: 'specs', priceUnit: 'image', currency: 'USD', discountRate: 0.85,
    price: 0.02, inputPrice: null, outputPrice: null,
    pricingConfig: { billingMode: 'matrix_unit', defaults: { n: 1, quality: 'medium' }, prices: { low: 0.02, medium: 0.08, auto: 0.08, high: 0.22, xhigh: 0.3, max: 0.35 } },
  },
  'gpt-image-2.5-sunburst': {
    name: 'gpt-image-2.5-sunburst', fullName: 'GPT Image 2.5 Sunburst', serviceType: 'image', factory: 'openai',
    billingType: 'specs', priceUnit: 'image', currency: 'USD', discountRate: 0.85,
    price: 0.02, inputPrice: null, outputPrice: null,
    pricingConfig: { billingMode: 'matrix_unit', defaults: { n: 1, quality: 'medium' }, prices: { low: 0.02, medium: 0.08, auto: 0.08, high: 0.22, xhigh: 0.3, max: 0.35 } },
  },
  'gpt-image-2.5-flare': {
    name: 'gpt-image-2.5-flare', fullName: 'GPT Image 2.5 Flare', serviceType: 'image', factory: 'openai',
    billingType: 'specs', priceUnit: 'image', currency: 'USD', discountRate: 0.85,
    price: 0.02, inputPrice: null, outputPrice: null,
    pricingConfig: { billingMode: 'matrix_unit', defaults: { n: 1, quality: 'medium' }, prices: { low: 0.02, medium: 0.08, auto: 0.08, high: 0.22, xhigh: 0.3, max: 0.35 } },
  },
  'gpt-image-2': {
    name: 'gpt-image-2', fullName: 'GPT Image 2', serviceType: 'image', factory: 'openai',
    billingType: 'specs', priceUnit: 'image', currency: 'USD', discountRate: 0.85,
    price: 0.02, inputPrice: null, outputPrice: null,
    pricingConfig: { billingMode: 'matrix_unit', defaults: { n: 1, quality: 'medium' }, prices: { low: 0.02, medium: 0.08, auto: 0.08, high: 0.22 } },
  },
  'gemini-nano-banana-2.1': {
    name: 'gemini-nano-banana-2.1', fullName: 'Gemini Nano Banana 2.1', serviceType: 'image', factory: 'gemini',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: 0.0336, inputPrice: 1.5, outputPrice: 30, pricingConfig: null,
  },
  'gemini-3-pro-image': {
    name: 'gemini-3-pro-image', fullName: 'Gemini 3 Pro Image', serviceType: 'image', factory: 'gemini',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: 0.134, inputPrice: 2, outputPrice: 120, pricingConfig: null,
  },
  'gemini-3.1-flash-image': {
    name: 'gemini-3.1-flash-image', fullName: 'Gemini 3.1 Flash Image', serviceType: 'image', factory: 'gemini',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: 0.0672, inputPrice: 0.5, outputPrice: 60, pricingConfig: null,
  },
  'gemini-3.1-flash-lite-image': {
    name: 'gemini-3.1-flash-lite-image', fullName: 'Gemini 3.1 Flash Lite Image', serviceType: 'image', factory: 'gemini',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: 0.0336, inputPrice: 0.25, outputPrice: 30, pricingConfig: null,
  },
  'gemini-2.5-flash-image': {
    name: 'gemini-2.5-flash-image', fullName: 'Gemini 2.5 Flash Image', serviceType: 'image', factory: 'gemini',
    billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1,
    price: 0.039, inputPrice: 0.3, outputPrice: 30, pricingConfig: null,
  },
  'doubao-seedream-5-5-261028': {
    name: 'doubao-seedream-5-5-261028', fullName: 'Seedream 5.5', serviceType: 'image', factory: 'volcengine',
    billingType: 'unified', priceUnit: 'call', currency: 'USD', discountRate: 1,
    price: 0.03731343, inputPrice: null, outputPrice: null,
    pricingConfig: { conversionRate: 6.7 },
  },
  'doubao-seedream-5-0-pro-260628': {
    name: 'doubao-seedream-5-0-pro-260628', fullName: 'Seedream 5.0 Pro', serviceType: 'image', factory: 'volcengine',
    billingType: 'unified', priceUnit: 'call', currency: 'USD', discountRate: 1,
    price: 0.08955224, inputPrice: null, outputPrice: null,
    pricingConfig: { conversionRate: 6.7, defaults: { size: '2K' }, sizePricing: { '1K': 0.04477612, '2K': 0.08955224, '4K': 0.08955224 } },
  },
  'doubao-seedream-5-0-flash-260915': {
    name: 'doubao-seedream-5-0-flash-260915', fullName: 'Seedream 5.0 Flash', serviceType: 'image', factory: 'volcengine',
    billingType: 'unified', priceUnit: 'call', currency: 'USD', discountRate: 1,
    price: 0.01791045, inputPrice: null, outputPrice: null,
    pricingConfig: { conversionRate: 6.7 },
  },
  'doubao-seedream-5-0-260128': {
    name: 'doubao-seedream-5-0-260128', fullName: 'Seedream 5.0', serviceType: 'image', factory: 'volcengine',
    billingType: 'unified', priceUnit: 'image', currency: 'USD', discountRate: 1,
    price: 0.032, inputPrice: null, outputPrice: null, pricingConfig: null,
  },
  'doubao-seedream-4-5-251128': {
    name: 'doubao-seedream-4-5-251128', fullName: 'Seedream 4.5', serviceType: 'image', factory: 'volcengine',
    billingType: 'unified', priceUnit: 'image', currency: 'USD', discountRate: 1,
    price: 0.03731343, inputPrice: null, outputPrice: null,
    pricingConfig: { conversionRate: 6.7 },
  },
  'doubao-seedream-4-0-250828': {
    name: 'doubao-seedream-4-0-250828', fullName: 'Seedream 4.0', serviceType: 'image', factory: 'volcengine',
    billingType: 'unified', priceUnit: 'image', currency: 'USD', discountRate: 1,
    price: 0.02985075, inputPrice: null, outputPrice: null,
    pricingConfig: { conversionRate: 6.7 },
  },

  // === Text / Chat ===
  'gemini-4-hydrogen': { name: 'gemini-4-hydrogen', fullName: 'Gemini 4 Hydrogen', serviceType: 'text', factory: 'gemini', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 1.5, outputPrice: 7.5, pricingConfig: null },
  'gemini-4-carbon': { name: 'gemini-4-carbon', fullName: 'Gemini 4 Carbon', serviceType: 'text', factory: 'gemini', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 4, outputPrice: 20, pricingConfig: null },
  'gemini-4-argon': { name: 'gemini-4-argon', fullName: 'Gemini 4 Argon', serviceType: 'text', factory: 'gemini', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 4, outputPrice: 20, pricingConfig: null },
  'gemini-3.8-flash': { name: 'gemini-3.8-flash', fullName: 'Gemini 3.8 Flash', serviceType: 'text', factory: 'gemini', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 0.75, outputPrice: 3.75, pricingConfig: null },
  'gemini-3.5-flash': { name: 'gemini-3.5-flash', fullName: 'Gemini 3.5 Flash', serviceType: 'text', factory: 'gemini', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 1.5, outputPrice: 9, pricingConfig: null },
  'gemini-3.1-pro-preview': { name: 'gemini-3.1-pro-preview', fullName: 'Gemini 3.1 Pro Preview', serviceType: 'text', factory: 'gemini', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 2, outputPrice: 12, pricingConfig: null },
  'gemini-3-flash-preview': { name: 'gemini-3-flash-preview', fullName: 'Gemini 3 Flash Preview', serviceType: 'text', factory: 'gemini', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 0.5, outputPrice: 3, pricingConfig: null },

  'gpt-6.3-astra': { name: 'gpt-6.3-astra', fullName: 'GPT-6.3 Astra', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 8, outputPrice: 40, pricingConfig: null },
  'gpt-6.1-terra': { name: 'gpt-6.1-terra', fullName: 'GPT-6.1 Terra', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 0.85, price: null, inputPrice: 1, outputPrice: 5, pricingConfig: null },
  'gpt-6.1-sol': { name: 'gpt-6.1-sol', fullName: 'GPT-6.1 Sol', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 2, outputPrice: 10, pricingConfig: null },
  'gpt-6-astra': { name: 'gpt-6-astra', fullName: 'GPT-6 Astra', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 8, outputPrice: 40, pricingConfig: null },
  'gpt-6-sol': { name: 'gpt-6-sol', fullName: 'GPT-6 Sol', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 2, outputPrice: 10, pricingConfig: null },
  'gpt-6-luna': { name: 'gpt-6-luna', fullName: 'GPT-6 Luna', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 0.1, outputPrice: 0.5, pricingConfig: null },
  'gpt-5.6-terra': { name: 'gpt-5.6-terra', fullName: 'GPT-5.6 Terra', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 2, outputPrice: 12, pricingConfig: null },
  'gpt-5.6-sol': { name: 'gpt-5.6-sol', fullName: 'GPT-5.6 Sol', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 5, outputPrice: 30, pricingConfig: null },
  'gpt-5.6-luna': { name: 'gpt-5.6-luna', fullName: 'GPT-5.6 Luna', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 0.2, outputPrice: 1.2, pricingConfig: null },
  'gpt-5.5': { name: 'gpt-5.5', fullName: 'GPT-5.5', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 5, outputPrice: 30, pricingConfig: null },
  'gpt-5.4': { name: 'gpt-5.4', fullName: 'GPT-5.4', serviceType: 'text', factory: 'openai', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 2.5, outputPrice: 15, pricingConfig: null },

  'claude-opus-5-5': { name: 'claude-opus-5-5', fullName: 'Claude Opus 5.5', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 4, outputPrice: 20, pricingConfig: null },
  'claude-sonnet-5-5': { name: 'claude-sonnet-5-5', fullName: 'Claude Sonnet 5.5', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 2, outputPrice: 10, pricingConfig: null },
  'claude-haiku-5-5': { name: 'claude-haiku-5-5', fullName: 'Claude Haiku 5.5', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 0.1, outputPrice: 0.5, pricingConfig: null },
  'claude-opus-5': { name: 'claude-opus-5', fullName: 'Claude Opus 5', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 5, outputPrice: 25, pricingConfig: null },
  'claude-sonnet-5': { name: 'claude-sonnet-5', fullName: 'Claude Sonnet 5', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 3, outputPrice: 15, pricingConfig: null },
  'claude-fable-5-1': { name: 'claude-fable-5-1', fullName: 'Claude Fable 5.1', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 10, outputPrice: 50, pricingConfig: null },
  'claude-fable-5': { name: 'claude-fable-5', fullName: 'Claude Fable 5', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 10, outputPrice: 50, pricingConfig: null },
  'claude-opus-4-8': { name: 'claude-opus-4-8', fullName: 'Claude Opus 4.8', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 5, outputPrice: 25, pricingConfig: null },
  'claude-opus-4-7': { name: 'claude-opus-4-7', fullName: 'Claude Opus 4.7', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 5, outputPrice: 25, pricingConfig: null },
  'claude-opus-4-6': { name: 'claude-opus-4-6', fullName: 'Claude Opus 4.6', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 5, outputPrice: 25, pricingConfig: null },
  'claude-sonnet-4-6': { name: 'claude-sonnet-4-6', fullName: 'Claude Sonnet 4.6', serviceType: 'text', factory: 'claude', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 3, outputPrice: 15, pricingConfig: null },

  'deepseek-v4-pro': { name: 'deepseek-v4-pro', fullName: 'DeepSeek V4 Pro', serviceType: 'text', factory: 'deepseek', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 1.32, outputPrice: 3.96, pricingConfig: null },
  'deepseek-v4-flash': { name: 'deepseek-v4-flash', fullName: 'DeepSeek V4 Flash', serviceType: 'text', factory: 'deepseek', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 0.3, outputPrice: 1.2, pricingConfig: null },
  'deepseek-flash': { name: 'deepseek-flash', fullName: 'DeepSeek Flash', serviceType: 'text', factory: 'deepseek', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 0.3, outputPrice: 1.2, pricingConfig: null },
  'kimi-k3.1-pro': { name: 'kimi-k3.1-pro', fullName: 'Kimi K3.1 Pro', serviceType: 'text', factory: 'moonshot', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 1.94029851, outputPrice: 10.14925373, pricingConfig: { conversionRate: 6.7 } },
  'qwen3.8-max': { name: 'qwen3.8-max', fullName: 'Qwen 3.8 Max', serviceType: 'text', factory: 'qwen', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 1.8, outputPrice: 5.3, pricingConfig: null },
  'MiniMax-M3.1-Flash': { name: 'MiniMax-M3.1-Flash', fullName: 'MiniMax M3.1 Flash', serviceType: 'text', factory: 'minimax', billingType: 'separated', priceUnit: 'token', currency: 'USD', discountRate: 1, price: null, inputPrice: 0.15, outputPrice: 0.6, pricingConfig: null },
}

interface CatalogCacheEntry {
  models: Map<string, FiremuxModelPricing>
  fetchedAt: number
  source: 'live' | 'fallback'
}

const catalogCache = new Map<string, CatalogCacheEntry>()
const inflightFetches = new Map<string, Promise<CatalogCacheEntry>>()

function mapCatalogType(type: unknown): PricingServiceType | null {
  const s = String(type || '')
  if (s === '1') return 'text'
  if (s === '2') return 'image'
  if (s === '3') return 'video'
  return null
}

function parseJsonSafe(raw: unknown): Record<string, any> | null {
  if (!raw) return null
  if (typeof raw === 'object') return raw as Record<string, any>
  try {
    const parsed = JSON.parse(String(raw))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

async function fetchOriginRecords(origin: string): Promise<FiremuxModelPricing[]> {
  const resp = await fetch(`${origin}/sys/model/page?current=1&size=200`, {
    method: 'GET',
    signal: AbortSignal.timeout(5_000),
  })
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  const json = await resp.json() as any
  const records = Array.isArray(json?.data?.records) ? json.data.records : []
  const out: FiremuxModelPricing[] = []
  for (const r of records) {
    if (!r?.name) continue
    const serviceType = mapCatalogType(r.type)
    if (!serviceType) continue
    out.push({
      name: String(r.name),
      fullName: String(r.fullName || r.name),
      serviceType,
      factory: String(r.factory || ''),
      billingType: String(r.billingType || ''),
      priceUnit: String(r.priceUnit || ''),
      currency: String(r.currency || 'USD'),
      discountRate: typeof r.discountRate === 'number' && Number.isFinite(r.discountRate) ? r.discountRate : 1,
      price: typeof r.price === 'number' && Number.isFinite(r.price) ? r.price : null,
      inputPrice: typeof r.inputPrice === 'number' && Number.isFinite(r.inputPrice) ? r.inputPrice : null,
      outputPrice: typeof r.outputPrice === 'number' && Number.isFinite(r.outputPrice) ? r.outputPrice : null,
      pricingConfig: parseJsonSafe(r.pricingConfig),
    })
  }
  return out
}

export async function getFiremuxCatalog(baseUrl?: string | null, forceRefresh = false): Promise<CatalogCacheEntry> {
  const origin = extractFiremuxOrigin(baseUrl) || 'https://api.firemux.com'
  const cached = catalogCache.get(origin)
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached
  }
  const existing = inflightFetches.get(origin)
  if (existing) {
    // 缓存过期但已有旧快照时直接返回旧值，后台异步刷新，避免前端阻塞等待外网
    if (!forceRefresh && cached) return cached
    return existing
  }

  const task = (async (): Promise<CatalogCacheEntry> => {
    // 先以内置快照打底，再叠加线上目录（.cn 站点不展示海外模型，因此 .cn 同时合入 .com 作为补充）
    const map = new Map<string, FiremuxModelPricing>()
    for (const [k, v] of Object.entries(FALLBACK_CATALOG)) {
      map.set(k.toLowerCase(), v)
    }
    let liveOk = false
    const originsToQuery = origin.endsWith('.cn')
      ? ['https://api.firemux.com', origin]
      : [origin]

    for (const target of originsToQuery) {
      try {
        const list = await fetchOriginRecords(target)
        for (const item of list) {
          map.set(item.name.toLowerCase(), item)
        }
        if (list.length > 0) liveOk = true
      } catch {
        // 离线或超时时静默保留兜底快照，不阻塞业务调用
      }
    }

    const entry: CatalogCacheEntry = {
      models: map,
      fetchedAt: Date.now(),
      source: liveOk ? 'live' : 'fallback',
    }
    catalogCache.set(origin, entry)
    return entry
  })()

  inflightFetches.set(origin, task)
  void task.finally(() => {
    if (inflightFetches.get(origin) === task) inflightFetches.delete(origin)
  })
  // stale-while-revalidate：已有旧缓存直接返回，不阻塞当次请求
  if (!forceRefresh && cached) {
    return cached
  }
  return await task
}

/** 后台预热 Firemux 价格目录（服务启动时按已启用的 Firemux 渠道静默拉取，消除首次打开工作台 ~1s 阻塞） */
export async function warmupFiremuxCatalog(baseUrls: Array<string | null | undefined>): Promise<void> {
  const origins = [...new Set(baseUrls.map(u => extractFiremuxOrigin(u)).filter((o): o is string => Boolean(o)))]
  await Promise.allSettled(origins.map(origin => getFiremuxCatalog(origin)))
}

export async function findFiremuxModelPricing(baseUrl: string | null | undefined, model: string | null | undefined): Promise<FiremuxModelPricing | null> {
  if (!model || !isFiremuxBaseUrl(baseUrl)) return null
  const clean = String(model).trim().replace(/^models\//, '')
  const catalog = await getFiremuxCatalog(baseUrl)
  return catalog.models.get(clean.toLowerCase()) || null
}

function getConversionRate(spec?: FiremuxModelPricing | null): number {
  const r = Number(spec?.pricingConfig?.conversionRate)
  return Number.isFinite(r) && r > 1 ? r : DEFAULT_CNY_RATE
}

function lookupCaseInsensitive(table: Record<string, any> | undefined, key: string): number | null {
  if (!table || typeof table !== 'object') return null
  const lower = key.toLowerCase()
  for (const [k, v] of Object.entries(table)) {
    if (k.toLowerCase() === lower) {
      const n = Number(v)
      if (Number.isFinite(n)) return n
    }
  }
  return null
}

function extractHeaderCostUsd(headers?: Headers | Record<string, string> | null): number | null {
  if (!headers) return null
  const keys = ['x-firemux-cost-usd', 'x-firemux-cost', 'x-cost-usd']
  for (const k of keys) {
    const raw = headers instanceof Headers ? headers.get(k) : (headers[k] ?? headers[k.toLowerCase()])
    if (raw != null && raw !== '') {
      const n = Number(raw)
      if (Number.isFinite(n) && n >= 0) return n
    }
  }
  return null
}

/** 估算 Seedance 像素宽高（用于无 usage 返回时的前置费用预估） */
export function resolveSeedancePixels(resolution?: string | null, aspectRatio?: string | null): { width: number; height: number } {
  const res = (resolution || '720p').toLowerCase()
  const baseShort = res === '1080p' ? 1080 : res === '480p' ? 480 : 720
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
      return baseShort === 1080 ? { width: 1920, height: 1080 } : baseShort === 480 ? { width: 854, height: 480 } : { width: 1280, height: 720 }
  }
}

/** 计算文本/对话调用费用 */
export async function calculateFiremuxTextCost(opts: {
  baseUrl?: string | null
  model?: string | null
  inputTokens?: number | null
  outputTokens?: number | null
  cachedInputTokens?: number | null
}): Promise<FiremuxCostResult | null> {
  if (!isFiremuxBaseUrl(opts.baseUrl) || !opts.model) return null
  const spec = await findFiremuxModelPricing(opts.baseUrl, opts.model)
  if (!spec) return null

  const inTok = Math.max(0, Number(opts.inputTokens || 0))
  const outTok = Math.max(0, Number(opts.outputTokens || 0))
  const cachedTok = Math.max(0, Number(opts.cachedInputTokens || 0))
  const uncachedIn = Math.max(0, inTok - cachedTok)
  const inPrice = spec.inputPrice ?? 0
  const outPrice = spec.outputPrice ?? 0
  const cachedPrice = Number(spec.pricingConfig?.cachedInputPrice)
  const effectiveCachedPrice = Number.isFinite(cachedPrice) ? cachedPrice : inPrice

  const rawUsd = ((uncachedIn * inPrice + cachedTok * effectiveCachedPrice + outTok * outPrice) / 1_000_000) * (spec.discountRate || 1)
  const rate = getConversionRate(spec)
  const costUsd = roundUsd(rawUsd)
  const totalTok = inTok + outTok

  return {
    provider: 'firemux',
    model: spec.name,
    service_type: 'text',
    currency: 'USD',
    cost_usd: costUsd,
    cost_cny: roundCny(costUsd * rate),
    exchange_rate: rate,
    estimated: totalTok === 0,
    billing_mode: 'token',
    breakdown: `${inTok.toLocaleString()} in + ${outTok.toLocaleString()} out tokens`,
    usage: {
      input_tokens: inTok,
      output_tokens: outTok,
      ...(cachedTok > 0 ? { cached_input_tokens: cachedTok } : {}),
      total_tokens: totalTok,
    },
  }
}

/** 计算图片生成调用费用 */
export async function calculateFiremuxImageCost(opts: {
  baseUrl?: string | null
  model?: string | null
  size?: string | null
  quality?: string | null
  count?: number | null
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number } | null
  responseHeaders?: Headers | Record<string, string> | null
}): Promise<FiremuxCostResult | null> {
  if (!isFiremuxBaseUrl(opts.baseUrl) || !opts.model) return null
  const spec = await findFiremuxModelPricing(opts.baseUrl, opts.model)
  const rate = getConversionRate(spec)

  const headerCost = extractHeaderCostUsd(opts.responseHeaders)
  if (headerCost !== null) {
    const costUsd = roundUsd(headerCost)
    return {
      provider: 'firemux',
      model: spec?.name || opts.model,
      service_type: 'image',
      currency: 'USD',
      cost_usd: costUsd,
      cost_cny: roundCny(costUsd * rate),
      exchange_rate: rate,
      estimated: false,
      billing_mode: 'header',
      breakdown: `网关实时计费`,
      usage: { count: Math.max(1, Number(opts.count || 1)) },
    }
  }

  if (!spec) return null
  const count = Math.max(1, Number(opts.count || 1))
  const discount = spec.discountRate || 1

  // 1) Gemini 图片模型：若响应带 usageMetadata 则优先按 token 计费，否则按 1K 单价兜底
  if (spec.billingType === 'separated' && spec.priceUnit === 'token') {
    const promptTok = Number(opts.usageMetadata?.promptTokenCount || 0)
    const candTok = Number(opts.usageMetadata?.candidatesTokenCount || 0)
    if (promptTok > 0 || candTok > 0) {
      const rawUsd = ((promptTok * (spec.inputPrice || 0) + candTok * (spec.outputPrice || 0)) / 1_000_000) * discount
      const costUsd = roundUsd(rawUsd)
      return {
        provider: 'firemux',
        model: spec.name,
        service_type: 'image',
        currency: 'USD',
        cost_usd: costUsd,
        cost_cny: roundCny(costUsd * rate),
        exchange_rate: rate,
        estimated: false,
        billing_mode: 'token',
        breakdown: `${promptTok.toLocaleString()} in + ${candTok.toLocaleString()} out tokens`,
        usage: { input_tokens: promptTok, output_tokens: candTok, total_tokens: promptTok + candTok, count },
      }
    }
    const unit = spec.price ?? 0
    const costUsd = roundUsd(unit * count * discount)
    return {
      provider: 'firemux',
      model: spec.name,
      service_type: 'image',
      currency: 'USD',
      cost_usd: costUsd,
      cost_cny: roundCny(costUsd * rate),
      exchange_rate: rate,
      estimated: true,
      billing_mode: 'image',
      breakdown: `${count} 张 × $${unit.toFixed(4)}/张 (1K参考)`,
      usage: { count },
    }
  }

  // 2) OpenAI GPT-Image 系列：按 quality 矩阵计费（默认 medium）
  const cfg = spec.pricingConfig || {}
  if (cfg.billingMode === 'matrix_unit' && cfg.prices) {
    const quality = String(opts.quality || cfg.defaults?.quality || 'medium')
    const unit = lookupCaseInsensitive(cfg.prices, quality) ?? lookupCaseInsensitive(cfg.prices, 'medium') ?? (spec.price ?? 0)
    const costUsd = roundUsd(unit * count * discount)
    return {
      provider: 'firemux',
      model: spec.name,
      service_type: 'image',
      currency: 'USD',
      cost_usd: costUsd,
      cost_cny: roundCny(costUsd * rate),
      exchange_rate: rate,
      estimated: !opts.quality,
      billing_mode: 'image',
      breakdown: `${count} 张 × ${quality} ($${unit.toFixed(4)}/张)`,
      usage: { count },
    }
  }

  // 3) 按 sizePricing 分档（如 Seedream 5.0 Pro / Qwen Image 3.0 Pro）
  if (cfg.sizePricing) {
    const sizeTier = inferImageSizeTier(opts.size, cfg.defaults?.size || '2K')
    const unit = lookupCaseInsensitive(cfg.sizePricing, sizeTier) ?? (spec.price ?? 0)
    const costUsd = roundUsd(unit * count * discount)
    return {
      provider: 'firemux',
      model: spec.name,
      service_type: 'image',
      currency: 'USD',
      cost_usd: costUsd,
      cost_cny: roundCny(costUsd * rate),
      exchange_rate: rate,
      estimated: false,
      billing_mode: 'image',
      breakdown: `${count} 张 × ${sizeTier} ($${unit.toFixed(4)}/张)`,
      usage: { count },
    }
  }

  // 4) 统一按张/按次计费（如 Seedream 5.5 / 5.0 / 4.5）
  const unit = spec.price ?? 0
  const costUsd = roundUsd(unit * count * discount)
  return {
    provider: 'firemux',
    model: spec.name,
    service_type: 'image',
    currency: 'USD',
    cost_usd: costUsd,
    cost_cny: roundCny(costUsd * rate),
    exchange_rate: rate,
    estimated: false,
    billing_mode: 'image',
    breakdown: `${count} 张 × $${unit.toFixed(4)}/张`,
    usage: { count },
  }
}

function inferImageSizeTier(size?: string | null, fallback = '2K'): string {
  if (!size) return fallback
  const s = size.trim().toUpperCase()
  if (s === '1K' || s === '2K' || s === '4K') return s
  const [w, h] = s.split('X').map(Number)
  if (!w || !h) return fallback
  const maxSide = Math.max(w, h)
  if (maxSide >= 3000) return '4K'
  if (maxSide >= 1500) return '2K'
  return '1K'
}

/** 将项目内通用分辨率归一化为各视频模型的计费分辨率键 */
function normalizeBillingVideoResolution(model: string, resolution?: string | null): string {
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
    if (r === '480p') return '480P'
    if (r === '1080p') return '1080P'
    return '720P'
  }
  if (m.startsWith('doubao-seedance-2-5')) {
    if (r === '480p') return '480p'
    if (r === '1080p') return '1080p'
    return '720p'
  }
  // Seedance 2.0 仅 480p / 720p
  return r === '480p' ? '480p' : '720p'
}

/** 计算视频生成调用费用 */
export async function calculateFiremuxVideoCost(opts: {
  baseUrl?: string | null
  model?: string | null
  duration?: number | null
  resolution?: string | null
  aspectRatio?: string | null
  hasVideoInput?: boolean
  usage?: {
    completion_tokens?: number
    total_tokens?: number
    input_video_duration?: number
    input_seconds?: number
    output_video_duration?: number
    output_seconds?: number
    input_image_count?: number
  } | null
  responseHeaders?: Headers | Record<string, string> | null
}): Promise<FiremuxCostResult | null> {
  if (!isFiremuxBaseUrl(opts.baseUrl) || !opts.model) return null
  const spec = await findFiremuxModelPricing(opts.baseUrl, opts.model)
  const rate = getConversionRate(spec)

  const headerCost = extractHeaderCostUsd(opts.responseHeaders)
  if (headerCost !== null) {
    const costUsd = roundUsd(headerCost)
    return {
      provider: 'firemux',
      model: spec?.name || opts.model,
      service_type: 'video',
      currency: 'USD',
      cost_usd: costUsd,
      cost_cny: roundCny(costUsd * rate),
      exchange_rate: rate,
      estimated: false,
      billing_mode: 'header',
      breakdown: `网关实时计费`,
      usage: { duration: opts.duration ?? undefined, resolution: opts.resolution ?? undefined },
    }
  }

  if (!spec) return null
  const discount = spec.discountRate || 1
  const cfg = spec.pricingConfig || {}
  const billingRes = normalizeBillingVideoResolution(spec.name, opts.resolution || cfg.defaultResolution)
  const durationSec = Math.max(1, Math.ceil(Number(opts.duration || 5)))

  // 1) Seedance 双档视频 Token 计费
  if (spec.billingType === 'separated' && spec.priceUnit === 'token') {
    const ratePerMillion = (opts.hasVideoInput && typeof cfg.inputVideoOutputPrice === 'number')
      ? cfg.inputVideoOutputPrice
      : (spec.outputPrice ?? 0)
    const actualTokens = Number(opts.usage?.completion_tokens || opts.usage?.total_tokens || 0)
    let tokens = actualTokens
    let estimated = false
    if (tokens <= 0) {
      const fps = Number(cfg.defaultFps || 24)
      const { width, height } = resolveSeedancePixels(billingRes, opts.aspectRatio)
      tokens = Math.round((width * height * fps * durationSec) / 1024)
      estimated = true
    }
    const costUsd = roundUsd((tokens / 1_000_000) * ratePerMillion * discount)
    return {
      provider: 'firemux',
      model: spec.name,
      service_type: 'video',
      currency: 'USD',
      cost_usd: costUsd,
      cost_cny: roundCny(costUsd * rate),
      exchange_rate: rate,
      estimated,
      billing_mode: 'video_token',
      breakdown: `${durationSec}s · ${billingRes} · ${(tokens / 1000).toFixed(1)}K tok × $${ratePerMillion.toFixed(2)}/1M`,
      usage: {
        output_tokens: tokens,
        total_tokens: tokens,
        duration: durationSec,
        resolution: billingRes,
      },
    }
  }

  // 2) 按秒 + 分辨率/统一单价计费（MiniMax H3 / H3-Fire / H3-Max / Aliyun Wan 3.0 / HappyWan / Sand.ai MAGI-2）
  const priceTable = cfg.resolutionPricing || cfg.prices
  const unitPrice = cfg.billingMode === 'unit' && typeof cfg.unitPrice === 'number' ? cfg.unitPrice : null
  const perSec = unitPrice
    ?? lookupCaseInsensitive(priceTable, billingRes)
    ?? lookupCaseInsensitive(priceTable, String(cfg.defaultResolution || '720P'))
    ?? (spec.price ?? 0)
  const actualOutSec = Number(opts.usage?.output_video_duration ?? opts.usage?.output_seconds)
  const effectiveOutSec = Number.isFinite(actualOutSec) && actualOutSec > 0 ? Math.ceil(actualOutSec) : durationSec

  let grossUsd = perSec * effectiveOutSec
  const breakdownParts = [`${effectiveOutSec}s × ${billingRes} × $${perSec.toFixed(3)}/s`]

  // 参考视频输入时长附加费
  const rawInSec = Number(opts.usage?.input_video_duration ?? opts.usage?.input_seconds)
  if (Number.isFinite(rawInSec) && rawInSec > 0) {
    const inSec = Math.ceil(rawInSec)
    const customInRate = lookupCaseInsensitive(cfg.inputVideoPrices, billingRes)
    const mult = typeof cfg.inputVideoPriceMultiplier === 'number' && cfg.inputVideoPriceMultiplier > 0
      ? cfg.inputVideoPriceMultiplier
      : null
    const inRate = customInRate ?? (mult !== null ? perSec * mult : null)
    if (inRate && inRate > 0) {
      grossUsd += inRate * inSec
      breakdownParts.push(`参考视频 ${inSec}s × $${inRate.toFixed(3)}/s`)
    }
  }

  // 超额参考图片附加费
  const rawImgCount = Number(opts.usage?.input_image_count)
  if (Number.isFinite(rawImgCount) && rawImgCount > 0 && typeof cfg.extraInputImagePrice === 'number' && cfg.extraInputImagePrice > 0) {
    const freeCount = typeof cfg.freeInputImageCount === 'number' ? Math.max(0, cfg.freeInputImageCount) : 0
    const extraImgs = Math.max(0, Math.ceil(rawImgCount) - freeCount)
    if (extraImgs > 0) {
      grossUsd += extraImgs * cfg.extraInputImagePrice
      breakdownParts.push(`超额参考图 ${extraImgs}张 × $${cfg.extraInputImagePrice.toFixed(3)}`)
    }
  }

  const costUsd = roundUsd(grossUsd * discount)
  return {
    provider: 'firemux',
    model: spec.name,
    service_type: 'video',
    currency: 'USD',
    cost_usd: costUsd,
    cost_cny: roundCny(costUsd * rate),
    exchange_rate: rate,
    estimated: false,
    billing_mode: 'second',
    breakdown: breakdownParts.join(' + '),
    usage: {
      duration: effectiveOutSec,
      resolution: billingRes,
    },
  }
}

/** 供前端拉取的 Firemux 精简价格表 */
export async function getFiremuxPricingSnapshot(baseUrl?: string | null) {
  const catalog = await getFiremuxCatalog(baseUrl)
  const models: Record<string, {
    name: string
    full_name: string
    service_type: PricingServiceType
    factory: string
    billing_type: string
    price_unit: string
    discount_rate: number
    price: number | null
    input_price: number | null
    output_price: number | null
    pricing_config: Record<string, any> | null
  }> = {}

  for (const item of catalog.models.values()) {
    models[item.name] = {
      name: item.name,
      full_name: item.fullName,
      service_type: item.serviceType,
      factory: item.factory,
      billing_type: item.billingType,
      price_unit: item.priceUnit,
      discount_rate: item.discountRate,
      price: item.price,
      input_price: item.inputPrice,
      output_price: item.outputPrice,
      pricing_config: item.pricingConfig,
    }
  }

  return {
    exchange_rate: DEFAULT_CNY_RATE,
    source: catalog.source,
    updated_at: new Date(catalog.fetchedAt).toISOString(),
    models,
  }
}

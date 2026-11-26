/**
 * Vendor presets of 接供应商, a static table (docs/gatex/models-catalog-design.md §3). The starting point is
 * AIStack's list (aistack-tcl admin/upstream-accounts/page.tsx DOMESTIC_PROVIDER_OPTIONS, 19 entries): its
 * 内置模型 entry is 私有化部署 here, and Google AI Studio and 其他（OpenAI 兼容） are added.
 *
 * Kimi, 智谱, DeepSeek and MiniMax point at upstream's native platforms (service/composite_platform.go:151-158,
 * domain_constants.go base URLs); everything else OpenAI-compatible is on the openai platform. A preset fills the
 * Base URL and offers its common models; the list is a convenience (the admin adds any model by hand) because
 * upstream's model listing of an account is not reliable.
 */
import type { ModelType, OpenAIProtocol } from '@/api/providers'

export interface PresetModel {
  /** The model id the vendor expects. */
  upstream: string
  /** The public code; defaults to the upstream id lower-cased. */
  code?: string
  model_type?: ModelType
  context_window: number
}

export interface VendorPreset {
  /** gatex_providers.vendor: lower-case letters, digits and - only. */
  id: string
  label: string
  platform: string
  base_url: string
  /** Native CN platforms: payg or coding. */
  account_mode?: 'payg' | 'coding'
  models: PresetModel[]
}

const K = 1024

export const VENDOR_PRESETS: readonly VendorPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    platform: 'openai',
    base_url: 'https://api.openai.com/v1',
    models: [
      { upstream: 'gpt-5', context_window: 400_000 },
      { upstream: 'gpt-5-mini', context_window: 400_000 },
      { upstream: 'gpt-4.1', context_window: 1_047_576 },
      { upstream: 'text-embedding-3-large', model_type: 'embedding', context_window: 8 * K }
    ]
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    platform: 'anthropic',
    base_url: 'https://api.anthropic.com',
    models: [
      { upstream: 'claude-sonnet-5-5', context_window: 200_000 },
      { upstream: 'claude-opus-5-5', context_window: 200_000 },
      { upstream: 'claude-haiku-5-5', context_window: 200_000 }
    ]
  },
  {
    id: 'gemini',
    label: 'Google AI Studio',
    platform: 'gemini',
    base_url: 'https://generativelanguage.googleapis.com',
    models: [
      { upstream: 'gemini-2.5-pro', context_window: 1_048_576 },
      { upstream: 'gemini-2.5-flash', context_window: 1_048_576 }
    ]
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    platform: 'deepseek',
    base_url: 'https://api.deepseek.com',
    account_mode: 'payg',
    models: [
      { upstream: 'deepseek-chat', context_window: 128 * K },
      { upstream: 'deepseek-reasoner', context_window: 128 * K }
    ]
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    platform: 'minimax',
    base_url: 'https://api.minimaxi.com/v1',
    account_mode: 'payg',
    models: [{ upstream: 'MiniMax-M2', context_window: 200_000 }]
  },
  {
    id: 'zhipu',
    label: '智谱 GLM（按量 API Key）',
    platform: 'zhipu',
    base_url: 'https://open.bigmodel.cn/api/paas/v4',
    account_mode: 'payg',
    models: [
      { upstream: 'glm-4.6', context_window: 200_000 },
      { upstream: 'glm-4.5-air', context_window: 128 * K },
      { upstream: 'embedding-3', model_type: 'embedding', context_window: 8 * K }
    ]
  },
  {
    id: 'zhipu-coding-plan',
    label: '智谱 GLM Coding Plan（套餐）',
    platform: 'zhipu',
    base_url: 'https://open.bigmodel.cn/api/coding/paas/v4',
    account_mode: 'coding',
    models: [{ upstream: 'glm-4.6', context_window: 200_000 }]
  },
  {
    id: 'moonshot',
    label: 'Moonshot Kimi',
    platform: 'kimi',
    base_url: 'https://api.moonshot.cn/v1',
    account_mode: 'payg',
    models: [
      { upstream: 'kimi-k2-0905-preview', context_window: 256 * K },
      { upstream: 'moonshot-v1-128k', context_window: 128 * K }
    ]
  },
  {
    // domain_constants.go DefaultKimiCodingBaseURL
    id: 'kimi-coding-plan',
    label: 'Kimi Coding Plan（套餐）',
    platform: 'kimi',
    base_url: 'https://api.kimi.com/coding/v1',
    account_mode: 'coding',
    models: [{ upstream: 'kimi-for-coding', context_window: 256 * K }]
  },
  {
    id: 'qwen',
    label: '阿里云百炼（通义千问）',
    platform: 'openai',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: [
      { upstream: 'qwen-plus', context_window: 128 * K },
      { upstream: 'qwen-max', context_window: 32 * K },
      { upstream: 'qwen3-coder-plus', context_window: 1_000_000 },
      { upstream: 'text-embedding-v4', model_type: 'embedding', context_window: 8 * K }
    ]
  },
  {
    id: 'doubao',
    label: '火山方舟（豆包）',
    platform: 'openai',
    base_url: 'https://ark.cn-beijing.volces.com/api/v3',
    models: [
      { upstream: 'doubao-seed-1-6-250615', context_window: 256 * K },
      { upstream: 'doubao-1-5-pro-32k-250115', context_window: 32 * K }
    ]
  },
  {
    id: 'hunyuan',
    label: '腾讯混元',
    platform: 'openai',
    base_url: 'https://api.hunyuan.cloud.tencent.com/v1',
    models: [
      { upstream: 'hunyuan-turbos-latest', context_window: 32 * K },
      { upstream: 'hunyuan-t1-latest', context_window: 32 * K }
    ]
  },
  {
    id: 'qianfan',
    label: '百度千帆',
    platform: 'openai',
    base_url: 'https://qianfan.baidubce.com/v2',
    models: [
      { upstream: 'ernie-4.5-turbo-128k', context_window: 128 * K },
      { upstream: 'ernie-x1-turbo-32k', context_window: 32 * K }
    ]
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    platform: 'openai',
    base_url: 'https://api.siliconflow.cn/v1',
    models: [
      { upstream: 'deepseek-ai/DeepSeek-V3', context_window: 128 * K },
      { upstream: 'Qwen/Qwen3-32B', context_window: 128 * K },
      { upstream: 'BAAI/bge-m3', model_type: 'embedding', context_window: 8 * K }
    ]
  },
  {
    id: 'modelscope',
    label: '魔搭 ModelScope',
    platform: 'openai',
    base_url: 'https://api-inference.modelscope.cn/v1',
    models: [{ upstream: 'Qwen/Qwen3-32B', context_window: 128 * K }]
  },
  {
    id: 'stepfun',
    label: '阶跃星辰 StepFun',
    platform: 'openai',
    base_url: 'https://api.stepfun.com/v1',
    models: [
      { upstream: 'step-2-16k', context_window: 16 * K },
      { upstream: 'step-1-8k', context_window: 8 * K }
    ]
  },
  {
    id: 'baichuan',
    label: '百川智能',
    platform: 'openai',
    base_url: 'https://api.baichuan-ai.com/v1',
    models: [{ upstream: 'Baichuan4-Turbo', context_window: 32 * K }]
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    platform: 'openai',
    base_url: 'https://openrouter.ai/api/v1',
    models: [
      { upstream: 'openai/gpt-5', context_window: 400_000 },
      { upstream: 'anthropic/claude-sonnet-4.5', context_window: 200_000 }
    ]
  },
  {
    id: 'groq',
    label: 'Groq',
    platform: 'openai',
    base_url: 'https://api.groq.com/openai/v1',
    models: [{ upstream: 'llama-3.3-70b-versatile', context_window: 128 * K }]
  },
  {
    id: 'together',
    label: 'Together AI',
    platform: 'openai',
    base_url: 'https://api.together.xyz/v1',
    models: [{ upstream: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', context_window: 128 * K }]
  },
  { id: 'other', label: '其他（OpenAI 兼容）', platform: 'openai', base_url: '', models: [] }
]

export const presetOf = (id: string): VendorPreset | undefined => VENDOR_PRESETS.find((p) => p.id === id)

/** The OpenAI protocol a preset starts with: Responses for OpenAI itself, Chat Completions for everything else. */
export const presetProtocol = (id: string): OpenAIProtocol => (id === 'openai' ? 'responses' : 'chat_completions')

/** A URL compared loosely: the host case-insensitive, trailing slashes ignored. */
function sameUrl(a: string, b: string): boolean {
  const norm = (s: string): string => {
    const v = s.trim()
    try {
      const u = new URL(v)
      return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`
    } catch {
      return v.replace(/\/+$/, '')
    }
  }
  return !!a.trim() && !!b.trim() && norm(a) === norm(b)
}

/**
 * The preset an existing account most likely came from (纳管): of its platform, the one with its Base URL, else
 * the one with its account mode, else the first.
 */
export function guessPreset(platform: string, baseUrl: string, accountMode: string): VendorPreset | undefined {
  const list = VENDOR_PRESETS.filter((p) => p.platform === platform)
  return list.find((p) => sameUrl(p.base_url, baseUrl)) ?? (accountMode ? list.find((p) => p.account_mode === accountMode) : undefined) ?? list[0]
}

/** The public code a model starts with: its upstream id lower-cased, spaces and colons made dashes. */
export const codeOf = (upstream: string): string =>
  upstream
    .trim()
    .toLowerCase()
    .replace(/[\s:]+/g, '-')

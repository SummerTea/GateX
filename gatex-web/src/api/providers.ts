/**
 * 模型供应商 onboarding (backend/internal/gatex/httpapi/handlers_providers.go, gatex/providers): upstream API key
 * accounts created and edited from a vendor's point of view, platform administrator only.
 *
 * - kind `self_hosted`: a private deployment, one model (one model_mapping entry);
 *   kind `vendor`: one vendor credential, many models (one entry per model);
 *   kind `external`: an account added in upstream's console (no GateX record): its scheduling fields can be
 *   edited here, its credentials and models cannot (409 GATEX_PROVIDER_EXTERNAL_READONLY); an API key one can be
 *   claimed as a vendor.
 * - A new account joins no group: it serves nobody until a catalog model that uses it is published.
 * - The connection test is upstream's SSE test (api/accounts.ts streamAccountTest). A failed test can leave the
 *   account in error and out of scheduling; nothing undoes that by itself: `provider.needs_recovery`, and
 *   recoverProvider puts it back.
 * - A full edit carries the `provider.version` it was loaded with (409 GATEX_PROVIDER_CHANGED when someone saved
 *   in between); it cannot remove a code published from the account or change its upstream model (409
 *   GATEX_PROVIDER_CODE_PUBLISHED, data.codes).
 */
import type { ProviderAccount } from './accounts'
import { http } from './http'
import type { PaginatedResponse } from './types'

export { MODEL_TYPES, type ModelType } from './catalog'

export const PROVIDER_KINDS = ['self_hosted', 'vendor', 'external'] as const
export type ProviderKind = (typeof PROVIDER_KINDS)[number]

/** Protocols a private deployment speaks (providers.SelfHostedPlatforms). */
export const SELF_HOSTED_PLATFORMS = ['openai', 'anthropic', 'gemini'] as const

/** The platforms a vendor (and a claimed account) can be on: the self-hosted ones plus upstream's native CN ones. */
export const VENDOR_PLATFORMS = [...SELF_HOSTED_PLATFORMS, 'kimi', 'zhipu', 'deepseek', 'minimax'] as const

/** How an openai-platform account is spoken to. */
export const OPENAI_PROTOCOLS = ['chat_completions', 'responses'] as const
export type OpenAIProtocol = (typeof OPENAI_PROTOCOLS)[number]

/** providers.go limits. */
export const PROVIDER_LIMITS = { name: 100, url: 500, apiKey: 2000, models: 100, concurrency: 10000, loadFactor: 10000, priority: 10000, upstream: 200, contextWindow: 100_000_000 } as const

/** A model code: what the account is asked for, and a catalog code candidate (catalog.go codeRe). */
export const CODE_RE = /^[a-z0-9][a-z0-9._/-]{0,127}$/

export interface ProviderModel {
  code: string
  /** What the code is sent upstream as ('' when the mapping key was removed upstream). */
  upstream: string
  /** '' for an external account. */
  model_type: string
  context_window: number
}

export interface ProviderInfo {
  kind: ProviderKind
  /** Preset id (views/platform/providers/presets.ts); '' for a private deployment or an external account. */
  vendor: string
  vendor_name: string
  metrics_url: string
  models: ProviderModel[]
  /**
   * In error, or in a temporary state that is still running (rate limit, overload, temporary pause, a model rate
   * limit): recoverProvider clears it. Never for a paused (schedulable off) or disabled account.
   */
  needs_recovery: boolean
  /** The GateX record's updated_at, opaque; sent back by a full edit. '' for an external account. */
  version: string
  /** '' unless the platform is openai. */
  openai_protocol: OpenAIProtocol | ''
  /** Code → upstream model of the catalog models published (or being published) with this account as a source. */
  published_codes: Record<string, string>
}

/** Upstream's account object (credentials redacted) with the provider fields beside it. */
export interface ProviderItem extends ProviderAccount {
  current_concurrency: number
  provider: ProviderInfo
}

export interface ProviderDraft {
  code: string
  /** Set when the draft was created. */
  model_id?: number
  /** Set when it was not (GATEX_MODEL_CODE_TAKEN: the catalog already has the code). */
  reason?: string
  message?: string
}

export interface ProviderModelInput {
  code: string
  upstream: string
  model_type: string
  context_window: number
}

export interface ProviderSchedule {
  priority?: number
  concurrency?: number
  /** 0 clears it. */
  load_factor?: number
  /** Upstream proxy; on create absent = none, on an edit 0 clears it and absent keeps it. */
  proxy_id?: number
}

export interface CreateProviderBody extends ProviderSchedule {
  kind: 'self_hosted' | 'vendor'
  name: string
  platform: string
  /** Native CN platforms only: payg (default) or coding. */
  account_mode?: string
  /** openai platform only; absent = responses for api.openai.com, chat_completions otherwise. */
  openai_protocol?: OpenAIProtocol
  vendor?: string
  vendor_name?: string
  base_url: string
  api_key: string
  metrics_url?: string
  models: ProviderModelInput[]
  /** 同时生成目录草稿: one catalog draft per model code, with the new account as its source. */
  create_drafts?: boolean
}

/**
 * The scheduling fields alone (proxy_id included) edit any account; any other field makes it a full edit
 * (self_hosted and vendor only), which then carries all of them and the `version` it was loaded with; api_key or
 * account_mode empty or absent keeps the stored one, openai_protocol absent keeps the current one.
 */
export interface UpdateProviderBody extends ProviderSchedule {
  version?: string
  name?: string
  account_mode?: string
  openai_protocol?: OpenAIProtocol
  vendor?: string
  vendor_name?: string
  base_url?: string
  api_key?: string
  metrics_url?: string
  models?: ProviderModelInput[]
}

/** The list's filters: those of upstream's account list, plus the kind. */
export interface ListProvidersParams {
  page: number
  page_size: number
  kind?: ProviderKind | ''
  platform?: string
  type?: string
  status?: string
  group?: string
  search?: string
  sort_by?: string
  sort_order?: 'asc' | 'desc'
}

const clean = (p: object): Record<string, unknown> => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== ''))

export async function listProviders(p: ListProvidersParams, signal?: AbortSignal): Promise<PaginatedResponse<ProviderItem>> {
  return (await http.get<PaginatedResponse<ProviderItem>>('/gatex/admin/providers', { params: clean(p), signal })).data
}

export async function getProvider(id: number, signal?: AbortSignal): Promise<ProviderItem> {
  return (await http.get<ProviderItem>(`/gatex/admin/providers/${id}`, { signal })).data
}

export async function createProvider(body: CreateProviderBody): Promise<ProviderItem & { drafts?: ProviderDraft[] }> {
  return (await http.post<ProviderItem & { drafts?: ProviderDraft[] }>('/gatex/admin/providers', body)).data
}

export async function updateProvider(id: number, body: UpdateProviderBody): Promise<ProviderItem> {
  return (await http.put<ProviderItem>(`/gatex/admin/providers/${id}`, body)).data
}

/**
 * 409 GATEX_PROVIDER_ALREADY_MANAGED, 400 GATEX_PROVIDER_NOT_CLAIMABLE (not an API key account), 400
 * GATEX_PROVIDER_PLATFORM_UNSUPPORTED (not one of VENDOR_PLATFORMS).
 */
export async function claimProvider(id: number, body: { vendor: string; vendor_name?: string }): Promise<ProviderItem> {
  return (await http.post<ProviderItem>(`/gatex/admin/providers/${id}/claim`, body)).data
}

/**
 * 恢复调度: clears the error and temporary state; scheduling is switched back on only if the account was in
 * error. 409 GATEX_PROVIDER_DISABLED for a disabled account.
 */
export async function recoverProvider(id: number): Promise<ProviderItem> {
  return (await http.post<ProviderItem>(`/gatex/admin/providers/${id}/recover`)).data
}

/** Upstream's proxy (GET /admin/proxies/all), the fields the picker shows. */
export interface UpstreamProxy {
  id: number
  name: string
  protocol: string
  host: string
  port: number
  status: string
}

export async function listAllProxies(signal?: AbortSignal): Promise<UpstreamProxy[]> {
  return (await http.get<UpstreamProxy[]>('/admin/proxies/all', { signal })).data
}

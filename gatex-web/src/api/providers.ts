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
 */
import type { ProviderAccount } from './accounts'
import { http } from './http'
import type { PaginatedResponse } from './types'

export { MODEL_TYPES, type ModelType } from './catalog'

export const PROVIDER_KINDS = ['self_hosted', 'vendor', 'external'] as const
export type ProviderKind = (typeof PROVIDER_KINDS)[number]

/** Protocols a private deployment speaks (providers.SelfHostedPlatforms). */
export const SELF_HOSTED_PLATFORMS = ['openai', 'anthropic', 'gemini'] as const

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
  /** In error or out of scheduling: a failed test leaves an account so, recoverProvider puts it back. */
  needs_recovery: boolean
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
}

export interface CreateProviderBody extends ProviderSchedule {
  kind: 'self_hosted' | 'vendor'
  name: string
  platform: string
  /** Native CN platforms only: payg (default) or coding. */
  account_mode?: string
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
 * The scheduling fields alone edit any account; any other field makes it a full edit (self_hosted and vendor
 * only), which then carries all of them; api_key empty or absent keeps the stored key.
 */
export interface UpdateProviderBody extends ProviderSchedule {
  name?: string
  account_mode?: string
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

/** 409 GATEX_PROVIDER_ALREADY_MANAGED, 400 GATEX_PROVIDER_NOT_CLAIMABLE (not an API key account). */
export async function claimProvider(id: number, body: { vendor: string; vendor_name?: string }): Promise<ProviderItem> {
  return (await http.post<ProviderItem>(`/gatex/admin/providers/${id}/claim`, body)).data
}

/** 恢复调度: clears the error and rate-limit state and switches scheduling back on. */
export async function recoverProvider(id: number): Promise<ProviderItem> {
  return (await http.post<ProviderItem>(`/gatex/admin/providers/${id}/recover`)).data
}

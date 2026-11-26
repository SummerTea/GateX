/**
 * 模型供应商: upstream's account endpoints (platform administrator only; backend/internal/handler/admin/
 * account_handler.go, mirrors the used part of frontend/src/api/admin/accounts.ts).
 *
 * Semantics that matter for every caller (docs/gatex/providers-routing-notes.md):
 * - PUT is a partial update: a scalar that is not sent is not changed; `group_ids: []` unbinds every group;
 *   a non-empty `credentials` deletes the non-sensitive keys it does not carry; `extra` is replaced as a whole.
 *   The provider page therefore edits accounts through GateX's /gatex/admin/providers (api/providers.ts),
 *   which applies those rules server side; this module keeps the list, the switch, delete and the test.
 * - POST /:id/test answers 200 with an SSE stream even when the test fails: the verdict is in the events.
 * - A 409 mixed channel warning is NOT the usual envelope: `{error:'mixed_channel_warning', message}`.
 */
import { getAuthToken } from '@/session/storage'
import { currentEpoch, http, noteComplianceRequired, recoverAccessToken } from './http'
import type { PaginatedResponse } from './types'
import { getAPIBaseURL } from './url'

export type AccountStatus = 'active' | 'inactive' | 'error'

export interface AccountGroup {
  id: number
  name: string
  platform: string
}

/** The fields of upstream's account object this page reads (credentials are already redacted by the server). */
export interface ProviderAccount {
  id: number
  name: string
  notes: string | null
  platform: string
  type: string
  /** Non-sensitive keys only; `api_key` and the like never come back (see `credentials_status`). */
  credentials?: Record<string, unknown>
  /** `has_api_key` and friends: whether a secret is stored. */
  credentials_status?: Record<string, boolean>
  extra?: Record<string, unknown>
  /** Upstream proxy the account's requests go through; null for none. */
  proxy_id?: number | null
  concurrency: number
  load_factor?: number | null
  current_concurrency?: number
  priority: number
  status: AccountStatus
  error_message: string | null
  last_used_at: string | null
  schedulable: boolean
  rate_limit_reset_at: string | null
  overload_until: string | null
  temp_unschedulable_until: string | null
  temp_unschedulable_reason: string | null
  quota_limit?: number | null
  quota_used?: number | null
  quota_daily_limit?: number | null
  quota_daily_used?: number | null
  quota_weekly_limit?: number | null
  quota_weekly_used?: number | null
  group_ids?: number[]
  groups?: AccountGroup[]
  created_at: string
  updated_at: string
}

export const ACCOUNT_SORTS = ['name', 'status', 'priority', 'last_used_at', 'created_at'] as const

/** `status` also takes the runtime filters the server derives (rate_limited, temp_unschedulable, unschedulable). */
export interface ListAccountsParams {
  page: number
  page_size: number
  platform?: string
  type?: string
  status?: string
  /** A group id, or `ungrouped`. */
  group?: string
  search?: string
  sort_by?: string
  sort_order?: 'asc' | 'desc'
}

const clean = (p: object): Record<string, unknown> => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== ''))

export async function listAccounts(p: ListAccountsParams, signal?: AbortSignal): Promise<PaginatedResponse<ProviderAccount>> {
  return (await http.get<PaginatedResponse<ProviderAccount>>('/admin/accounts', { params: clean(p), signal })).data
}

export async function getAccount(id: number, signal?: AbortSignal): Promise<ProviderAccount> {
  return (await http.get<ProviderAccount>(`/admin/accounts/${id}`, { signal })).data
}

export interface CreateAccountBody {
  name: string
  notes?: string | null
  platform: string
  type: 'apikey'
  credentials: Record<string, unknown>
  extra?: Record<string, unknown>
  concurrency?: number
  priority?: number
  load_factor?: number
  /** Always sent on create: without it the server binds `<platform>-default`. */
  group_ids: number[]
  confirm_mixed_channel_risk?: boolean
}

export async function createAccount(body: CreateAccountBody): Promise<ProviderAccount> {
  return (await http.post<ProviderAccount>('/admin/accounts', body)).data
}

/** Only top-level fields that changed; see the file comment. */
export interface UpdateAccountBody {
  name?: string
  notes?: string | null
  credentials?: Record<string, unknown>
  extra?: Record<string, unknown>
  concurrency?: number
  /** 0 or less clears it. */
  load_factor?: number
  priority?: number
  status?: AccountStatus
  group_ids?: number[]
  confirm_mixed_channel_risk?: boolean
}

export async function updateAccount(id: number, body: UpdateAccountBody): Promise<ProviderAccount> {
  return (await http.put<ProviderAccount>(`/admin/accounts/${id}`, body)).data
}

export async function deleteAccount(id: number): Promise<void> {
  await http.delete(`/admin/accounts/${id}`)
}

export async function setAccountSchedulable(id: number, schedulable: boolean): Promise<ProviderAccount> {
  return (await http.post<ProviderAccount>(`/admin/accounts/${id}/schedulable`, { schedulable })).data
}

/** Clears the error state, rate limits and temporary unschedulability. */
export async function clearAccountError(id: number): Promise<ProviderAccount> {
  return (await http.post<ProviderAccount>(`/admin/accounts/${id}/clear-error`)).data
}

export interface AccountModel {
  id: string
  display_name?: string
}

export async function listAccountModels(id: number, signal?: AbortSignal): Promise<AccountModel[]> {
  return (await http.get<AccountModel[]>(`/admin/accounts/${id}/models`, { signal })).data
}

/**
 * 409 `{error:'mixed_channel_warning', message}`: the account would sit in a group together with accounts of
 * another channel (Anthropic and Antigravity). The envelope has no `code`/`reason`, so http.ts hands it over
 * as a 409 carrying neither; that is what is recognised here.
 */
export function isMixedChannelWarning(e: unknown): e is { status: 409; message: string } {
  const err = (e ?? {}) as { status?: number; code?: unknown; reason?: unknown; message?: unknown }
  return err.status === 409 && err.code === undefined && err.reason === undefined && typeof err.message === 'string' && err.message.startsWith('mixed_channel_warning')
}

/* ---- the connectivity test (SSE) ---- */

export interface AccountTestEvent {
  type: string
  text?: string
  model?: string
  success?: boolean
  error?: string
}

export interface AccountTestRequest {
  model_id: string
  /** The upstream test takes a prompt only for image models; empty for text. */
  prompt?: string
  mode?: string
}

const testUrl = (id: number): string => `${getAPIBaseURL()}/admin/accounts/${id}/test`

async function postTest(id: number, body: AccountTestRequest, token: string | null, signal?: AbortSignal): Promise<Response> {
  return fetch(testUrl(id), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept-Language': 'zh-CN', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    signal
  })
}

/** Rejection of a test that never produced a stream (the request itself was refused). */
async function refusal(res: Response): Promise<{ status: number; message: string }> {
  let message = ''
  try {
    const body = (await res.json()) as { message?: unknown }
    // The same 423 hook an axios request reaches: the platform administrator must confirm the compliance statement.
    noteComplianceRequired(res.status, body)
    if (typeof body.message === 'string') message = body.message
  } catch {
    /* not JSON */
  }
  return { status: res.status, message: message || `HTTP ${res.status}` }
}

/**
 * Runs the test and hands every event to `onEvent` as it arrives. Resolves when the stream ends; it rejects
 * only when no stream came (refused request, network failure, abort). Whether the test passed is in the
 * events (`test_complete.success`, `error`): the HTTP status is 200 either way.
 */
export async function streamAccountTest(id: number, body: AccountTestRequest, onEvent: (e: AccountTestEvent) => void, signal?: AbortSignal): Promise<void> {
  const epoch = currentEpoch()
  let token = getAuthToken()
  let res = await postTest(id, body, token, signal)
  if (res.status === 401) {
    // The recovery http.ts gives every other request (identity epoch, silent session recovery, session lost),
    // then one replay: never with another team's token after a switch.
    token = await recoverAccessToken(epoch, token)
    res = await postTest(id, body, token, signal)
  }
  if (!res.ok) throw await refusal(res)
  const reader = res.body?.getReader()
  if (!reader) throw { status: res.status, message: 'No response body' }
  const decoder = new TextDecoder()
  let buffer = ''
  const flushLine = (line: string): void => {
    if (!line.startsWith('data:')) return
    const text = line.slice(5).trim()
    if (!text) return
    try {
      onEvent(JSON.parse(text) as AccountTestEvent)
    } catch {
      /* a line that is not an event */
    }
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) flushLine(line.replace(/\r$/, ''))
  }
  buffer += decoder.decode()
  flushLine(buffer.replace(/\r$/, ''))
}

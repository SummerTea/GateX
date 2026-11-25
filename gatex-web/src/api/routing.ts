/**
 * Upstream group routing and account scheduling, as the 路由策略 page uses them (platform administrator).
 * Mirrors backend/internal/handler/admin (group_handler.go, account_handler.go) and docs/gatex/providers-routing-notes.md.
 *
 * What the writes may carry is part of the types below: a group update never has a `platform` (changing it
 * breaks every key of the group at once), an account update is ONE scheduling field and never `credentials`,
 * `extra` or `group_ids` (the server merges those, a partial one deletes keys).
 */
import { http } from './http'
import type { PaginatedResponse } from './types'

/** The part of upstream's AdminGroup this page reads (GET /admin/groups, GET /admin/groups/:id). */
export interface RoutingGroup {
  id: number
  name: string
  platform: string
  rate_multiplier: number
  is_exclusive: boolean
  status: string
  subscription_type: string
  /** Group requests per minute (0 = no limit). */
  rpm_limit: number
  claude_code_only: boolean
  fallback_group_id: number | null
  fallback_group_id_on_invalid_request: number | null
  /** Model pattern -> account ids; `null` when the group has none. */
  model_routing: Record<string, number[]> | null
  model_routing_enabled: boolean
  /** Bound accounts (omitted by the server when not computed). */
  account_count?: number
}

export interface ListGroupsParams {
  page?: number
  page_size?: number
  platform?: string
  /** At most 100 characters (server side). */
  search?: string
}

const clean = (p: object): Record<string, unknown> => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== ''))

export async function listRoutingGroups(p: ListGroupsParams, signal?: AbortSignal): Promise<PaginatedResponse<RoutingGroup>> {
  return (await http.get<PaginatedResponse<RoutingGroup>>('/admin/groups', { params: clean(p), signal })).data
}

/** Largest page upstream serves (response.ParsePagination): used to read every group / every account of a group at once. */
export const MAX_PAGE_SIZE = 1000

export async function getRoutingGroup(id: number, signal?: AbortSignal): Promise<RoutingGroup> {
  return (await http.get<RoutingGroup>(`/admin/groups/${id}`, { signal })).data
}

/**
 * PUT /admin/groups/:id carries only what changed (a missing field is left alone):
 * - `model_routing`: the whole rule set. `{}` clears it; `null` (or missing) changes NOTHING, so a clear is never null;
 * - `model_routing_enabled`: the switch alone keeps the rules;
 * - `fallback_group_id` / `fallback_group_id_on_invalid_request`: a group id, or 0 to clear.
 */
export interface GroupRoutingPatch {
  model_routing?: Record<string, number[]>
  model_routing_enabled?: boolean
  fallback_group_id?: number
  fallback_group_id_on_invalid_request?: number
}

export async function updateRoutingGroup(id: number, patch: GroupRoutingPatch): Promise<RoutingGroup> {
  return (await http.put<RoutingGroup>(`/admin/groups/${id}`, patch)).data
}

/* ---- accounts of a group ---- */

/** The part of upstream's account this page reads. Credentials and extra are not kept. */
export interface SchedulingAccount {
  id: number
  name: string
  platform: string
  type: string
  /** active | inactive | error */
  status: string
  error_message?: string
  schedulable: boolean
  /** Smaller = preferred. */
  priority: number
  concurrency: number
  /** Null/absent = the account's concurrency counts. */
  load_factor?: number | null
  /** Requests in flight now. */
  current_concurrency?: number
  /** Antigravity account that also serves Anthropic groups (`extra.mixed_scheduling`). */
  mixed_scheduling?: boolean
}

export const PRIORITY_RANGE = { min: 1, max: 9999 } as const
export const CONCURRENCY_RANGE = { min: 1, max: 100000 } as const
export const LOAD_FACTOR_MAX = 10000

/** GET /admin/accounts?group=<id>: the accounts bound to a group (lite rows, sorted by name). */
export async function listGroupAccounts(groupId: number, signal?: AbortSignal): Promise<{ items: SchedulingAccount[]; total: number }> {
  const res = await http.get<PaginatedResponse<RawAccount>>('/admin/accounts', { params: { group: groupId, page: 1, page_size: MAX_PAGE_SIZE, lite: '1' }, signal })
  return { items: res.data.items.map(pick), total: res.data.total }
}

type RawAccount = SchedulingAccount & { extra?: Record<string, unknown> }

const pick = (a: RawAccount): SchedulingAccount => ({
  id: a.id,
  name: a.name,
  platform: a.platform,
  type: a.type,
  status: a.status,
  error_message: a.error_message,
  schedulable: a.schedulable,
  priority: a.priority,
  concurrency: a.concurrency,
  load_factor: a.load_factor ?? null,
  current_concurrency: a.current_concurrency,
  mixed_scheduling: a.extra?.mixed_scheduling === true
})

/** ONE scheduling field per request. `load_factor <= 0` clears it; above 10000 the server refuses. */
export type SchedulingPatch = { priority: number } | { concurrency: number } | { load_factor: number }

export async function updateAccountScheduling(id: number, patch: SchedulingPatch): Promise<SchedulingAccount> {
  return pick((await http.put<RawAccount>(`/admin/accounts/${id}`, patch)).data)
}

/* ---- global scheduler parameters (read only) ---- */

/** GET /admin/settings: the `openai_advanced_scheduler_*` keys (numbers arrive as strings). Never written from here. */
export const SCHEDULER_FLAGS = ['enabled', 'sticky_weighted_enabled', 'subscription_priority_enabled'] as const
export const SCHEDULER_NUMBERS = [
  'lb_top_k',
  'weight_priority',
  'weight_load',
  'weight_queue',
  'weight_error_rate',
  'weight_ttft',
  'weight_reset',
  'weight_quota_headroom',
  'weight_upstream_cost',
  'weight_previous_response',
  'weight_session_sticky'
] as const

export interface SchedulerParams {
  flags: Record<(typeof SCHEDULER_FLAGS)[number], boolean>
  /** The value in effect (`..._effective_x`) when the server reports one, else the configured one; '' = not reported. */
  numbers: Record<(typeof SCHEDULER_NUMBERS)[number], string>
}

export async function getSchedulerParams(signal?: AbortSignal): Promise<SchedulerParams> {
  const s = (await http.get<Record<string, unknown>>('/admin/settings', { signal })).data
  const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
  const flags = Object.fromEntries(SCHEDULER_FLAGS.map((k) => [k, s[`openai_advanced_scheduler_${k}`] === true])) as SchedulerParams['flags']
  const numbers = Object.fromEntries(SCHEDULER_NUMBERS.map((k) => [k, text(s[`openai_advanced_scheduler_effective_${k}`]) || text(s[`openai_advanced_scheduler_${k}`])])) as SchedulerParams['numbers']
  return { flags, numbers }
}

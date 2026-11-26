/**
 * 限流策略 (platform administrator): named policies of request and token windows, bound to a member row or an
 * API key (backend/internal/gatex/httpapi/handlers_rate.go, ratelimit/). Member and key are enforced together;
 * the first window that is full refuses. A policy marked `is_default` applies to every member row without a
 * binding; keys never fall back to it.
 */
import { http } from './http'
import type { PaginatedResponse } from './types'

const A = '/gatex/admin'

/** ratelimit/rules.go bounds. */
export const MAX_RULES_PER_KIND = 5
export const MAX_WINDOW_SECONDS = 86400
export const MAX_REQUEST_LIMIT = 2147483647
export const MAX_TOKEN_LIMIT = 2 ** 53 - 1
export const POLICY_NAME_MAX = 100
export const POLICY_DESCRIPTION_MAX = 500

export interface RateRule {
  limit: number
  window_seconds: number
}

export interface RatePolicy {
  id: number
  name: string
  description: string
  /** Sorted by window (the server stores them so). */
  request_rules: RateRule[]
  token_rules: RateRule[]
  is_default: boolean
  member_count: number
  key_count: number
  created_at: string
  updated_at: string
}

export interface RatePolicyInput {
  name: string
  description: string
  request_rules: RateRule[]
  token_rules: RateRule[]
  is_default: boolean
}

export type RateTargetType = 'member' | 'api_key'

export interface RateBinding {
  id: number
  policy_id: number
  policy_name: string
  target_type: RateTargetType
  /** GateX member id, or upstream key id. */
  target_id: number
  native_user_id: number
  /** Key bindings only. */
  key_name: string
  /** The member row's person (for a key: its owner's). */
  email: string
  display_name: string
  team_id: number
  team_name: string
  member_status: string
  /** The member was removed or the key deleted; the binding no longer applies to anyone. */
  gone: boolean
  created_at: string
  updated_at: string
}

export interface RateUsage extends RateRule {
  used: number
  reset_at: string
}

export interface RateSubject {
  type: RateTargetType
  id: number
  native_user_id: number
  /** binding | default (member rows only) | none */
  source: 'binding' | 'default' | 'none'
  policy: RatePolicy | null
  binding_id: number
  request_usage: RateUsage[]
  token_usage: RateUsage[]
  /** Redis could not be read: the usage lists are empty, the policy is still right. */
  usage_unavailable: boolean
}

export interface RateEffective {
  member: RateSubject | null
  api_key: RateSubject | null
}

const normal = (p: RatePolicy): RatePolicy => ({ ...p, request_rules: p.request_rules ?? [], token_rules: p.token_rules ?? [] })

export async function listRatePolicies(signal?: AbortSignal): Promise<RatePolicy[]> {
  return ((await http.get<RatePolicy[]>(`${A}/rate-policies`, { signal })).data ?? []).map(normal)
}

/** 400 GATEX_RATE_INVALID_POLICY (the message names the rule), 409 GATEX_RATE_POLICY_NAME_TAKEN. */
export async function createRatePolicy(body: RatePolicyInput): Promise<RatePolicy> {
  return normal((await http.post<RatePolicy>(`${A}/rate-policies`, body)).data)
}

/** A full replace. */
export async function updateRatePolicy(id: number, body: RatePolicyInput): Promise<RatePolicy> {
  return normal((await http.put<RatePolicy>(`${A}/rate-policies/${id}`, body)).data)
}

/** 409 GATEX_RATE_POLICY_IN_USE while anything is bound to it. */
export async function deleteRatePolicy(id: number): Promise<void> {
  await http.delete(`${A}/rate-policies/${id}`)
}

export interface RateBindingsParams {
  target_type?: RateTargetType | ''
  policy_id?: number | null
  search?: string
  page: number
  page_size: number
}

export async function listRateBindings(p: RateBindingsParams, signal?: AbortSignal): Promise<PaginatedResponse<RateBinding>> {
  const params = {
    page: p.page,
    page_size: p.page_size,
    ...(p.target_type ? { target_type: p.target_type } : {}),
    ...(p.policy_id ? { policy_id: p.policy_id } : {}),
    ...(p.search ? { search: p.search } : {})
  }
  const { data } = await http.get<PaginatedResponse<RateBinding>>(`${A}/rate-bindings`, { params, signal })
  return { ...data, items: data.items ?? [] }
}

/** Binds a target, replacing its earlier binding. 404 GATEX_RATE_TARGET_NOT_FOUND for a removed member or a deleted key. */
export async function putRateBinding(body: { target_type: RateTargetType; target_id: number; policy_id: number }): Promise<RateBinding> {
  return (await http.put<RateBinding>(`${A}/rate-bindings`, body)).data
}

export async function deleteRateBinding(id: number): Promise<void> {
  await http.delete(`${A}/rate-bindings/${id}`)
}

export async function effectiveRateLimits(target: { type: RateTargetType; id: number }, signal?: AbortSignal): Promise<RateEffective> {
  const params = target.type === 'member' ? { member_id: target.id } : { api_key_id: target.id }
  return (await http.get<RateEffective>(`${A}/rate-limits/effective`, { params, signal })).data
}

/* ---- display ---- */

/** 60 -> 1 分钟 style parts: the largest unit that divides the window. */
export function windowParts(seconds: number): { value: number; unit: 'day' | 'hour' | 'minute' | 'second' } {
  if (seconds % 86400 === 0) return { value: seconds / 86400, unit: 'day' }
  if (seconds % 3600 === 0) return { value: seconds / 3600, unit: 'hour' }
  if (seconds % 60 === 0) return { value: seconds / 60, unit: 'minute' }
  return { value: seconds, unit: 'second' }
}

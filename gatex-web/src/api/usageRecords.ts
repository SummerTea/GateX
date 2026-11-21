/**
 * Own call records (upstream's user endpoints, unchanged; mirrors frontend/src/api/usage.ts):
 * GET /usage, /usage/stats, /usage/:id, /usage/errors, /usage/errors/:id
 * (backend/internal/handler/usage_handler.go, dto/types.go UsageLog, service/ops_user_error.go).
 */
import { http } from './http'
import type { PaginatedResponse } from './types'

/** dto.UsageLog: the fields the pages use. Costs are USD. */
export interface UsageRecord {
  id: number
  request_id: string
  api_key_id: number
  group_id: number | null
  model: string
  service_tier?: string | null
  reasoning_effort?: string | null
  inbound_endpoint?: string | null
  upstream_endpoint?: string | null
  input_tokens: number
  output_tokens: number
  cache_creation_tokens: number
  cache_read_tokens: number
  input_cost: number
  output_cost: number
  cache_creation_cost: number
  cache_read_cost: number
  /** Standard price before the group rate multiplier. */
  total_cost: number
  /** What was charged. */
  actual_cost: number
  rate_multiplier: number
  /** 0 balance, 1 subscription */
  billing_type: number
  billing_mode?: string | null
  request_type: string
  stream: boolean
  duration_ms: number | null
  first_token_ms: number | null
  image_count: number
  user_agent?: string | null
  ip_address?: string | null
  session_id?: string | null
  created_at: string
  api_key?: { id: number; name: string } | null
  group?: { id: number; name: string } | null
}

/** service.UsageStats (GET /usage/stats) */
export interface UsageStats {
  total_requests: number
  total_input_tokens: number
  total_output_tokens: number
  total_cache_tokens: number
  total_tokens: number
  total_cost: number
  total_actual_cost: number
  average_duration_ms: number
}

/** service.UserErrorRequest (GET /usage/errors) */
export interface UsageErrorRow {
  id: number
  created_at: string
  model: string
  inbound_endpoint: string
  status_code: number
  /** auth, service_unavailable, upstream, internal, rate_limit, quota, invalid_request, cyber, other */
  category: string
  platform: string
  message: string
  key_name: string
  key_deleted: boolean
  client_ip?: string
  group_name?: string
  request_type?: number
  stream: boolean
  user_agent?: string
}

/** service.UserErrorRequestDetail (GET /usage/errors/:id) */
export interface UsageErrorDetail extends UsageErrorRow {
  error_body: string
  upstream_status_code?: number
}

export const USAGE_ERROR_CATEGORIES = ['auth', 'service_unavailable', 'upstream', 'internal', 'rate_limit', 'quota', 'invalid_request', 'cyber', 'other'] as const
export const REQUEST_TYPES = ['sync', 'stream', 'ws_v2', 'cyber', 'live'] as const

/** Query of GET /usage and /usage/stats. Dates are `YYYY-MM-DD` (the end day is inclusive), read in `timezone`. */
export interface UsageFilterParams {
  api_key_id?: number
  group_id?: number
  model?: string
  request_type?: string
  /** 0 balance, 1 subscription */
  billing_type?: number
  billing_mode?: string
  start_date?: string
  end_date?: string
  timezone?: string
}

export interface UsageListParams extends UsageFilterParams {
  page?: number
  page_size?: number
  sort_by?: string
  sort_order?: 'asc' | 'desc'
}

export interface UsageErrorParams {
  api_key_id?: number
  model?: string
  status_code?: number
  category?: string
  start_date?: string
  end_date?: string
  timezone?: string
  page?: number
  /** at most 100 on this endpoint */
  page_size?: number
}

/** Drops unset values: the server reads an empty string as an invalid number. */
const clean = <T extends object>(p: T): Partial<T> => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '')) as Partial<T>

export async function listUsageRecords(params: UsageListParams, signal?: AbortSignal): Promise<PaginatedResponse<UsageRecord>> {
  return (await http.get<PaginatedResponse<UsageRecord>>('/usage', { params: clean(params), signal })).data
}

export async function getUsageStats(params: UsageFilterParams, signal?: AbortSignal): Promise<UsageStats> {
  return (await http.get<UsageStats>('/usage/stats', { params: clean(params), signal })).data
}

export async function getUsageRecord(id: number, signal?: AbortSignal): Promise<UsageRecord> {
  return (await http.get<UsageRecord>(`/usage/${id}`, { signal })).data
}

/**
 * The 403 of /usage/errors while the administrator has the error view switched off
 * (usage_handler.go: `response.Forbidden(c, "Error requests view is disabled")`; the envelope carries no
 * reason, so the message is the only thing that tells it from any other 403).
 */
export function isErrorViewDisabled(e: unknown): boolean {
  const err = (e ?? {}) as { status?: number; message?: string }
  return err.status === 403 && /error requests view is disabled/i.test(String(err.message ?? ''))
}

/** 403 when the administrator has switched the error view off (allow_user_view_error_requests); see isErrorViewDisabled. */
export async function listUsageErrors(params: UsageErrorParams, signal?: AbortSignal): Promise<PaginatedResponse<UsageErrorRow>> {
  return (await http.get<PaginatedResponse<UsageErrorRow>>('/usage/errors', { params: clean(params), signal })).data
}

export async function getUsageError(id: number, signal?: AbortSignal): Promise<UsageErrorDetail> {
  return (await http.get<UsageErrorDetail>(`/usage/errors/${id}`, { signal })).data
}

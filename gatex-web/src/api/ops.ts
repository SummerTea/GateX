/**
 * 运维监控: the read-only part of upstream's ops endpoints, unchanged (platform administrator only;
 * backend/internal/handler/admin/ops_*.go, mirrors frontend/src/api/admin/ops.ts). Everything else of ops
 * (alert rules, silences, e-mail, runtime settings, system logs) stays in the console.
 * Every endpoint answers 404 OPS_DISABLED while the upstream switch `ops_monitoring_enabled` is off.
 */
import { http } from './http'
import type { PaginatedResponse } from './types'

export const OPS_TIME_RANGES = ['5m', '30m', '1h', '6h', '24h'] as const
export type OpsTimeRange = (typeof OPS_TIME_RANGES)[number]

export interface OpsRate {
  current: number
  peak: number
  avg: number
}

/** GET /admin/ops/realtime-traffic */
export interface OpsRealtime {
  /** False while the realtime monitor is switched off in the ops settings. */
  enabled: boolean
  summary: { window: string; qps: OpsRate; tps: OpsRate } | null
}

export interface OpsPercentiles {
  p50_ms?: number | null
  p90_ms?: number | null
  p95_ms?: number | null
  p99_ms?: number | null
  avg_ms?: number | null
  max_ms?: number | null
}

/** The overview of a window: counts, rates and latency percentiles. Fields a server may omit are optional. */
export interface OpsOverview {
  request_count_total: number
  success_count: number
  error_count_total: number
  business_limited_count?: number
  token_consumed?: number
  /** 0..1 */
  sla?: number
  error_rate?: number
  upstream_error_rate?: number
  qps?: OpsRate
  tps?: OpsRate
  duration?: OpsPercentiles
  ttft?: OpsPercentiles
  health_score?: number
}

export interface OpsThroughputPoint {
  bucket_start: string
  request_count: number
  token_consumed: number
  qps: number
  tps: number
}

export interface OpsErrorPoint {
  bucket_start: string
  error_count_total: number
  business_limited_count: number
  error_count_sla: number
  upstream_error_count_excl_429_529: number
  upstream_429_count: number
  upstream_529_count: number
}

/** GET /admin/ops/dashboard/snapshot-v2 */
export interface OpsSnapshot {
  generated_at: string
  overview: OpsOverview
  throughput_trend: { bucket: string; points: OpsThroughputPoint[] | null }
  error_trend: { bucket: string; points: OpsErrorPoint[] | null }
}

export interface OpsLatencyHistogram {
  total_requests: number
  buckets: Array<{ range: string; count: number }> | null
}

export interface OpsErrorDistribution {
  total: number
  items: Array<{ status_code: number; total: number; sla: number; business_limited: number }> | null
}

export interface OpsAlertEvent {
  id: number
  rule_id: number
  severity: string
  /** firing | resolved | manual_resolved */
  status: string
  title?: string
  description?: string
  metric_value?: number
  threshold_value?: number
  fired_at: string
  resolved_at?: string | null
}

/** One failed request (GET /admin/ops/request-errors). */
export interface OpsRequestError {
  id: number
  created_at: string
  phase: string
  type: string
  error_owner: string
  status_code: number
  platform: string
  model: string
  request_id: string
  message: string
  user_email: string
  api_key_name?: string
  account_name: string
  group_name: string
  inbound_endpoint?: string
}

const range = (time_range: OpsTimeRange) => ({ time_range })

export async function getOpsRealtime(signal?: AbortSignal): Promise<OpsRealtime> {
  return (await http.get<OpsRealtime>('/admin/ops/realtime-traffic', { params: { window: '1min' }, signal })).data
}

export async function getOpsSnapshot(r: OpsTimeRange, signal?: AbortSignal): Promise<OpsSnapshot> {
  return (await http.get<OpsSnapshot>('/admin/ops/dashboard/snapshot-v2', { params: range(r), signal })).data
}

export async function getOpsLatency(r: OpsTimeRange, signal?: AbortSignal): Promise<OpsLatencyHistogram> {
  return (await http.get<OpsLatencyHistogram>('/admin/ops/dashboard/latency-histogram', { params: range(r), signal })).data
}

export async function getOpsErrorDistribution(r: OpsTimeRange, signal?: AbortSignal): Promise<OpsErrorDistribution> {
  return (await http.get<OpsErrorDistribution>('/admin/ops/dashboard/error-distribution', { params: range(r), signal })).data
}

export async function listOpsAlertEvents(limit: number, signal?: AbortSignal): Promise<OpsAlertEvent[]> {
  return (await http.get<OpsAlertEvent[] | null>('/admin/ops/alert-events', { params: { limit }, signal })).data ?? []
}

export async function listOpsRequestErrors(
  p: { time_range: OpsTimeRange; status_codes?: string; page: number; page_size: number },
  signal?: AbortSignal
): Promise<PaginatedResponse<OpsRequestError>> {
  const params = { ...p, ...(p.status_codes ? {} : { status_codes: undefined }) }
  const { data } = await http.get<PaginatedResponse<OpsRequestError>>('/admin/ops/request-errors', { params, signal })
  return { ...data, items: data.items ?? [] }
}

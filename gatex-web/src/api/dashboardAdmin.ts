/**
 * GateX's platform dashboard reads (GET /gatex/admin/dashboard/*, platform administrator only;
 * backend/internal/gatex/httpapi/handlers_dashboard.go). They answer what upstream's dashboard cannot:
 * latency percentiles over a range, the latency per trend bucket, and a user ranking by cost, requests or tokens.
 *
 * `start_time` and `end_time` are a half-open range [start, end), read in the `timezone` of the request: RFC 3339,
 * or `YYYY-MM-DDTHH:mm` / `YYYY-MM-DD HH:mm` / `YYYY-MM-DD`. Every read here names the SERVER's zone (utils/serverZone.ts,
 * `withZone`), not the browser's that http.ts adds to other reads: buckets and days are the server's. At most 93 days;
 * by hour at most 7 days.
 * NOTE: upstream's own trend read (adminDashboard.ts) takes whole days with an INCLUSIVE end day; the conversion of one
 * window to both is `gatexWindow` / `upstreamDays` in views/dashboard/dashboardRange.ts.
 */
import { withZone } from '@/utils/serverZone'
import type { PlatformModelStat } from './adminDashboard'
import { http } from './http'

export interface DashboardWindow {
  start_time: string
  end_time: string
}

/** Narrows a read; absent = all. `model` is the raw usage_logs.model column, as upstream's trend filters it. */
export interface DashboardFilter {
  user_id?: number
  api_key_id?: number
  group_id?: number
  model?: string
}

/** One latency metric over the range, in milliseconds. The values are null while there is no sample. */
export interface LatencyStats {
  sample_count: number
  avg_ms: number | null
  p50_ms: number | null
  p90_ms: number | null
  p95_ms: number | null
  p99_ms: number | null
}

/** Output speed in tokens per second; the percentiles run descending: P90 is the rate 90% of requests reach. */
export interface ThroughputStats {
  sample_count: number
  avg: number | null
  p50: number | null
  p90: number | null
  p95: number | null
  p99: number | null
}

export interface LatencySummary {
  ttft: LatencyStats
  tpot: LatencyStats
  duration: LatencyStats
  tokens_per_second: ThroughputStats
}

/** A bucket with rows only. `date` is the key of upstream's trend bucket (`YYYY-MM-DD` or `YYYY-MM-DD HH:00`). */
export interface LatencyBucket {
  date: string
  average_ttft_ms: number | null
  ttft_sample_count: number
  average_duration_ms: number | null
}

export interface LatencyTrend {
  granularity: 'day' | 'hour'
  buckets: LatencyBucket[]
}

export type RankBy = 'cost' | 'requests' | 'tokens'

/** One ranking row: an UPSTREAM user (a member row's e-mail is synthetic: resolve it to the person). */
export interface RankedUser {
  user_id: number
  email: string
  username: string
  actual_cost: number
  requests: number
  /** The sum of the four kinds below. */
  tokens: number
  input_tokens: number
  output_tokens: number
  cache_creation_tokens: number
  cache_read_tokens: number
}

export interface UsersRanking {
  ranking: RankedUser[]
  total_actual_cost: number
  total_requests: number
  total_tokens: number
  /** The totals of the whole filtered range (not of the listed rows). */
  total_input_tokens: number
  total_output_tokens: number
  total_cache_creation_tokens: number
  total_cache_read_tokens: number
  sort_by: RankBy
  start_date: string
  end_date: string
}

const BASE = '/gatex/admin/dashboard'

export async function getLatencySummary(p: DashboardWindow & DashboardFilter, signal?: AbortSignal): Promise<LatencySummary> {
  return (await http.get<LatencySummary>(`${BASE}/latency-summary`, { params: withZone(p), signal })).data
}

export async function getLatencyTrend(p: DashboardWindow & DashboardFilter & { granularity: 'day' | 'hour' }, signal?: AbortSignal): Promise<LatencyTrend> {
  const data = (await http.get<LatencyTrend>(`${BASE}/latency-trend`, { params: withZone(p), signal })).data
  return { ...data, buckets: data.buckets ?? [] }
}

/** The model split of the window to the minute, most tokens first, grouped by the raw `usage_logs.model` column (the one every dashboard filter compares). */
export async function getModelStats(p: DashboardWindow & DashboardFilter, signal?: AbortSignal): Promise<PlatformModelStat[]> {
  return (await http.get<{ models: PlatformModelStat[] | null }>(`${BASE}/models`, { params: withZone(p), signal })).data.models ?? []
}

/** The ranking of upstream users; `user_id` has no meaning here, the others narrow it. */
export async function getUsersRanking(p: DashboardWindow & Omit<DashboardFilter, 'user_id'> & { sort_by: RankBy; limit: number }, signal?: AbortSignal): Promise<UsersRanking> {
  const data = (await http.get<UsersRanking>(`${BASE}/users-ranking`, { params: withZone(p), signal })).data
  return { ...data, ranking: data.ranking ?? [] }
}

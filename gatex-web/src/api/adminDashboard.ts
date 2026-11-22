/**
 * The platform-wide dashboard: upstream's admin dashboard endpoints, unchanged (platform administrator only;
 * backend/internal/handler/admin/dashboard_handler.go, mirrors frontend/src/api/admin/dashboard.ts).
 * Dates are `YYYY-MM-DD` read in the `timezone` http.ts adds to every GET; the end day is inclusive.
 */
import { http } from './http'

/** usagestats.DashboardStats: the fields the cards use. */
export interface PlatformStats {
  total_users: number
  today_new_users: number
  /** Users with a request today. */
  active_users: number
  stats_updated_at: string
  stats_stale: boolean
  total_api_keys: number
  active_api_keys: number
  total_accounts: number
  normal_accounts: number
  error_accounts: number
  ratelimit_accounts: number
  overload_accounts: number
  total_requests: number
  total_tokens: number
  total_cost: number
  total_actual_cost: number
  today_requests: number
  today_tokens: number
  today_cost: number
  today_actual_cost: number
  average_duration_ms: number
  /** Average per minute over the last five minutes. */
  rpm: number
  tpm: number
}

export interface PlatformTrendPoint {
  /** `YYYY-MM-DD`, or `YYYY-MM-DD HH:00` by hour. */
  date: string
  requests: number
  input_tokens: number
  output_tokens: number
  cache_creation_tokens: number
  cache_read_tokens: number
  total_tokens: number
  cost: number
  actual_cost: number
}

export interface PlatformModelStat {
  model: string
  requests: number
  total_tokens: number
  cost: number
  actual_cost: number
}

export interface PlatformGroupStat {
  group_id: number
  group_name: string
  requests: number
  total_tokens: number
  cost: number
  actual_cost: number
}

/** One row of the spending ranking; the user is the UPSTREAM row (its e-mail is `<team code>-<person's e-mail>`). */
export interface PlatformUserRank {
  user_id: number
  email: string
  username: string
  actual_cost: number
  requests: number
  tokens: number
}

export interface PlatformKeyTrendPoint {
  date: string
  api_key_id: number
  key_name: string
  requests: number
  tokens: number
}

export interface DashboardRange {
  start_date: string
  end_date: string
}

export async function getPlatformStats(signal?: AbortSignal): Promise<PlatformStats> {
  return (await http.get<PlatformStats>('/admin/dashboard/stats', { signal })).data
}

export async function getPlatformTrend(p: DashboardRange & { granularity: 'day' | 'hour' }, signal?: AbortSignal): Promise<PlatformTrendPoint[]> {
  return (await http.get<{ trend: PlatformTrendPoint[] | null }>('/admin/dashboard/trend', { params: p, signal })).data.trend ?? []
}

export async function getPlatformModels(p: DashboardRange, signal?: AbortSignal): Promise<PlatformModelStat[]> {
  return (await http.get<{ models: PlatformModelStat[] | null }>('/admin/dashboard/models', { params: p, signal })).data.models ?? []
}

export async function getPlatformGroups(p: DashboardRange, signal?: AbortSignal): Promise<PlatformGroupStat[]> {
  return (await http.get<{ groups: PlatformGroupStat[] | null }>('/admin/dashboard/groups', { params: p, signal })).data.groups ?? []
}

export async function getPlatformUserRanking(p: DashboardRange & { limit: number }, signal?: AbortSignal): Promise<PlatformUserRank[]> {
  return (await http.get<{ ranking: PlatformUserRank[] | null }>('/admin/dashboard/users-ranking', { params: p, signal })).data.ranking ?? []
}

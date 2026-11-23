/**
 * The member's own dashboard reads (upstream's user endpoints, unchanged; backend/internal/handler/usage_handler.go):
 * GET /usage/stats (usageRecords.ts), /usage/dashboard/snapshot-v2 and /usage/dashboard/models. They answer for the
 * member row of the token only, in whole days (`start_date`/`end_date`, the end day included) read in `timezone`.
 */
import { http } from './http'
import type { PlatformModelStat, PlatformTrendPoint } from './adminDashboard'

export interface MyDashboardFilter {
  start_date: string
  end_date: string
  group_id?: number
  api_key_id?: number
  model?: string
  /** The zone the days are read in: the server's (utils/serverZone.ts). */
  timezone?: string
}

/** userGroupStat: the split by plan (group). */
export interface MyGroupStat {
  group_id: number
  group_name: string
  requests: number
  total_tokens: number
  cost: number
  actual_cost: number
}

/** A model row of the member's split (the same fields as the platform's). */
export type MyModelStat = PlatformModelStat

export interface MySnapshot {
  granularity: 'hour' | 'day'
  /** Buckets with rows only; `YYYY-MM-DD` or `YYYY-MM-DD HH:00`. */
  trend: PlatformTrendPoint[]
  models: MyModelStat[]
  groups: MyGroupStat[]
}

const drop = <T extends object>(p: T): Partial<T> => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== '')) as Partial<T>

/** The trend, the model split and the plan split of the days in one read. */
export async function getMySnapshot(p: MyDashboardFilter & { granularity: 'hour' | 'day' }, signal?: AbortSignal): Promise<MySnapshot> {
  const { data } = await http.get<Partial<MySnapshot>>('/usage/dashboard/snapshot-v2', { params: drop({ ...p, include_trend: true, include_model_stats: true, include_group_stats: true }), signal })
  return { granularity: data.granularity ?? p.granularity, trend: data.trend ?? [], models: data.models ?? [], groups: data.groups ?? [] }
}

/** The model split alone: the models the filter offers (read without the model filter). */
export async function getMyModels(p: Omit<MyDashboardFilter, 'model'>, signal?: AbortSignal): Promise<MyModelStat[]> {
  const { data } = await http.get<{ models: MyModelStat[] | null }>('/usage/dashboard/models', { params: drop({ ...p, model_source: 'requested' }), signal })
  return data.models ?? []
}

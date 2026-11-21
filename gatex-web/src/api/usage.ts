/** Usage endpoints for the member dashboard (mirrors frontend/src/api/usage.ts). */
import { http } from './http'
import type { TrendResponse, UserDashboardStats } from './types'

export async function getDashboardStats(signal?: AbortSignal): Promise<UserDashboardStats> {
  const { data } = await http.get<UserDashboardStats>('/usage/dashboard/stats', { signal })
  return data
}

export async function getDashboardTrend(
  params: { start_date: string; end_date: string; granularity?: 'day' | 'hour' },
  signal?: AbortSignal
): Promise<TrendResponse> {
  const { data } = await http.get<TrendResponse>('/usage/dashboard/trend', { params, signal })
  return data
}

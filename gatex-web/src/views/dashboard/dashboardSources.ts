/**
 * Where the dashboard's model split and token trend are read from, in one place. Today both are upstream's
 * (whole days: `upstreamDays`). GateX is adding minute-precise reads with the same filters; switching a source is
 * a change of its body here (it can take the window as it is, `gatexWindow`), and no page changes.
 */
import { getPlatformModels, getPlatformTrend, type DashboardScope, type PlatformModelStat, type PlatformTrendPoint } from '@/api/adminDashboard'
import { upstreamDays, type DashRange, type Granularity } from './dashboardRange'

type Window = Pick<DashRange, 'start' | 'end'>

/** The tokens of the window by bucket. Hourly answers cover whole days: cut them with `windowTrend`. */
export const readTrend = (range: Window, scope: DashboardScope, granularity: Granularity, signal?: AbortSignal): Promise<PlatformTrendPoint[]> =>
  getPlatformTrend({ ...upstreamDays(range), ...scope, granularity }, signal)

/** The model split of the window. It does not read `model`: that filter is applied by the page. */
export const readModels = (range: Window, scope: Omit<DashboardScope, 'model'>, signal?: AbortSignal): Promise<PlatformModelStat[]> => getPlatformModels({ ...upstreamDays(range), ...scope }, signal)

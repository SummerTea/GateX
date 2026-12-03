import { ERROR_CLASSES, type DashboardWindow, type ErrorClass, type ErrorClassCounts, type ErrorReasonStat, type ErrorSummary, type ErrorSummaryBucket } from '@/api/dashboardAdmin'
import type { OpsErrorView } from '@/api/ops'
import { isCustom, rangeMinutes, type OpsFilters } from './opsFilters'

/**
 * The classes of the errors of a window (api/dashboardAdmin.ts ErrorSummary), in the order they are shown: the five that
 * count against the SLA, then the two that do not.
 */
export const SLA_CLASSES: readonly ErrorClass[] = ['upstream', 'upstream_429', 'upstream_529', 'platform', 'client']

/** Each class keeps its colour (an index of SERIES_CLASSES) whichever others are present: the upstream's warm, the platform's red, the request's blue, the rest grey. */
export const CLASS_COLOUR: Record<ErrorClass, number> = { upstream: 3, upstream_429: 2, upstream_529: 6, platform: 7, client: 0, business_limited: 8, stream_blocked: 4 }

export const isSla = (c: ErrorClass): boolean => SLA_CLASSES.includes(c)

export interface ClassRow {
  cls: ErrorClass
  count: number
  /** 0..1 of the errors of the window. */
  share: number
}

/** The classes that have errors, in their fixed order. */
export function classRows(classes: ErrorClassCounts | null | undefined): ClassRow[] {
  if (!classes) return []
  const total = ERROR_CLASSES.reduce((s, c) => s + num(classes[c]), 0)
  return ERROR_CLASSES.filter((c) => num(classes[c]) > 0).map((cls) => ({ cls, count: num(classes[cls]), share: total > 0 ? num(classes[cls]) / total : 0 }))
}

/**
 * What the error list opens at for a reason: its status codes, in the view its errors are in (all of them count against
 * the SLA: 计入 SLA; none: 不计入 SLA; some: 全部). The list filters on the codes alone, so it can hold other reasons of
 * the same code too.
 */
export function listOf(r: Pick<ErrorReasonStat, 'codes' | 'count' | 'sla'>): { codes: number[]; view: OpsErrorView } {
  const view: OpsErrorView = r.sla >= r.count ? 'errors' : r.sla <= 0 ? 'excluded' : 'all'
  return { codes: [...r.codes], view }
}

export interface Column {
  key: string
  label: string
  total: number
  /** The classes of the bucket that have errors, in their fixed order. */
  parts: Array<{ cls: ErrorClass; count: number }>
}

/** `YYYY-MM-DD` as `MM-DD`; `YYYY-MM-DD HH:00` as `HH:00` when every bucket is of one day, else `MM-DD HH:00`. */
export function bucketText(key: string, oneDay: boolean): string {
  const m = /^\d{4}-(\d{2}-\d{2})(?: (\d{2}:\d{2}))?$/.exec(key)
  if (!m) return key
  if (!m[2]) return m[1]
  return oneDay ? m[2] : `${m[1]} ${m[2]}`
}

/** A column a bucket (an hour or a day of the server's wall clock), split by class. */
export function columnsOf(trend: ErrorSummaryBucket[]): Column[] {
  const oneDay = new Set(trend.map((b) => b.start.slice(0, 10))).size <= 1
  return trend.map((b) => ({
    key: b.start,
    label: bucketText(b.start, oneDay),
    total: num(b.total),
    parts: ERROR_CLASSES.filter((c) => num(b.classes?.[c]) > 0).map((cls) => ({ cls, count: num(b.classes[cls]) }))
  }))
}

/**
 * What the ops page asks the error summary for: its window as a start and an end (a custom one as it is, a preset
 * the last so many minutes up to `now`, as the error list reads it), its platform and group, a column an hour (a
 * day beyond the seven days hours are given for).
 */
export function summaryQuery(f: OpsFilters, now = new Date()): DashboardWindow & { granularity: 'hour' | 'day'; platform?: string; group_id?: number } {
  const end = isCustom(f) ? Date.parse(f.end!) : now.getTime()
  const start = isCustom(f) ? Date.parse(f.start!) : end - rangeMinutes(f) * 60_000
  return {
    start_time: new Date(start).toISOString(),
    end_time: new Date(end).toISOString(),
    granularity: end - start <= 7 * 86_400_000 ? 'hour' : 'day',
    ...(f.platform ? { platform: f.platform } : {}),
    ...(f.groupId ? { group_id: f.groupId } : {})
  }
}

/** The figures of a summary the page can rely on; null while there are none (unavailable, or not read yet). */
export function totalsOf(s: ErrorSummary | null | undefined): { total: number; sla: number; recovered: number } | null {
  if (!s || !s.errors?.available || s.total === null || s.total === undefined) return null
  return { total: num(s.total), sla: num(s.sla), recovered: num(s.recovered?.total) }
}

const num = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

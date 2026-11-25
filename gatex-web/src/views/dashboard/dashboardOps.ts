import type { OpsAlertEvent, OpsAlertEventsQuery, OpsErrorsQuery, OpsQuery, OpsRequestError } from '@/api/ops'
import { getZone } from '@/utils/serverZone'
import { dayText, wallOf, wallToMs } from '@/utils/zoned'
import type { DashRange } from './dashboardRange'

const DAY = 86_400_000

/** The longest window upstream's ops reads answer (ops_handler.go parseOpsTimeRange). */
export const OPS_MAX_DAYS = 30

/**
 * The window of the ops panels: the dashboard's own, as instants (the ops reads take ISO, not the server's wall
 * clock). A window longer than the ops reads allow keeps its END and loses its beginning: the last 30 days.
 */
export function opsWindow(r: Pick<DashRange, 'start' | 'end'>): { start: Date; end: Date } {
  const earliest = new Date(r.end.getTime() - OPS_MAX_DAYS * DAY)
  return { start: r.start.getTime() < earliest.getTime() ? earliest : r.start, end: r.end }
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** The label of a bucket on the x axis on the SERVER's wall clock: the time of day, with the date for a window longer than a day. */
export function zonedBucketLabel(iso: string, long: boolean): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return String(iso ?? '')
  const w = wallOf(ms, getZone())
  const time = `${pad(w.h)}:${pad(w.mi)}`
  return long ? `${pad(w.mo)}-${pad(w.d)} ${time}` : time
}

/** What a windowed ops read is asked with. */
export function opsQuery(r: Pick<DashRange, 'start' | 'end'>): OpsQuery {
  const w = opsWindow(r)
  return { start_time: w.start.toISOString(), end_time: w.end.toISOString() }
}

/** The newest request errors of the window: the most the server lists at once (the day split reads these). */
export const ERROR_SAMPLE = 500
export function opsErrorsQuery(r: Pick<DashRange, 'start' | 'end'>): OpsErrorsQuery {
  return { ...opsQuery(r), view: 'all', sort_order: 'desc', page: 1, page_size: ERROR_SAMPLE }
}

export const ALERT_LIMIT = 50
export function opsAlertsQuery(r: Pick<DashRange, 'start' | 'end'>): OpsAlertEventsQuery {
  return { ...opsQuery(r), limit: ALERT_LIMIT }
}

/** Longer than a day: the axis of the trends carries the date. */
export const longWindow = (r: Pick<DashRange, 'start' | 'end'>): boolean => {
  const w = opsWindow(r)
  return w.end.getTime() - w.start.getTime() >= DAY
}

/** The days (server zone, `YYYY-MM-DD`) a window touches, first to last. */
export function windowDays(r: Pick<DashRange, 'start' | 'end'>): string[] {
  const w = opsWindow(r)
  const zone = getZone()
  const last = dayText(w.end.getTime() - 1, zone)
  const out: string[] = []
  let at = w.start.getTime()
  for (let i = 0; i < OPS_MAX_DAYS + 2; i++) {
    const day = dayText(at, zone)
    out.push(day)
    if (day >= last) break
    const wall = wallOf(at, zone)
    // The start of the next day, whatever the length of this one. A midnight that does not exist (clocks set
    // forward at midnight) lands in the day before: step from noon then, which always is in the next day.
    let next = wallToMs(wall.y, wall.mo, wall.d + 1, 0, 0, zone)
    if (dayText(next, zone) <= day) next = wallToMs(wall.y, wall.mo, wall.d + 1, 12, 0, zone)
    at = next
  }
  return out
}

export interface ErrorDayColumn {
  day: string
  total: number
  /** Count per status code, as listed in `codes` (the largest first), plus `other` for the codes past the legend. */
  parts: Array<{ code: string; count: number }>
}

export const LEGEND_CODES = 5

/** The request errors by day (server zone) and status code: the codes of the legend (the most frequent) and the rest as `other`. */
export function errorsByDay(rows: OpsRequestError[], days: string[]): { codes: string[]; columns: ErrorDayColumn[] } {
  const zone = getZone()
  const dayOf = (e: OpsRequestError): string => dayText(Date.parse(e.created_at), zone)
  const inWindow = rows.filter((e) => days.includes(dayOf(e)))
  const totals = new Map<string, number>()
  for (const e of inWindow) totals.set(String(e.status_code), (totals.get(String(e.status_code)) ?? 0) + 1)
  const codes = [...totals.entries()].sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0])).slice(0, LEGEND_CODES).map(([c]) => c)
  const hasOther = totals.size > codes.length
  const columns = days.map((day): ErrorDayColumn => {
    const mine = inWindow.filter((e) => dayOf(e) === day)
    const count = (c: string): number => mine.filter((e) => String(e.status_code) === c).length
    const parts = codes.map((code) => ({ code, count: count(code) }))
    if (hasOther) parts.push({ code: 'other', count: mine.filter((e) => !codes.includes(String(e.status_code))).length })
    return { day, total: mine.length, parts }
  })
  return { codes: hasOther ? [...codes, 'other'] : codes, columns }
}

export interface AlertRow {
  event: OpsAlertEvent
  /** The rule's name (`#id` when the rules could not be read). */
  rule: string
}

export function alertRows(events: OpsAlertEvent[], rules: Array<{ id: number; name: string }>): AlertRow[] {
  const names = new Map(rules.map((r) => [r.id, r.name]))
  return events
    .slice()
    .sort((a, b) => Date.parse(b.fired_at || b.created_at || '') - Date.parse(a.fired_at || a.created_at || ''))
    .map((event) => ({ event, rule: names.get(event.rule_id) || `#${event.rule_id}` }))
}

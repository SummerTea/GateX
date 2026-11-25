import type { OpsAlertEvent, OpsAlertEventsQuery, OpsQuery } from '@/api/ops'
import { getZone } from '@/utils/serverZone'
import { wallOf } from '@/utils/zoned'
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

export const ALERT_LIMIT = 50
export function opsAlertsQuery(r: Pick<DashRange, 'start' | 'end'>): OpsAlertEventsQuery {
  return { ...opsQuery(r), limit: ALERT_LIMIT }
}

/** Longer than a day: the axis of the trends carries the date. */
export const longWindow = (r: Pick<DashRange, 'start' | 'end'>): boolean => {
  const w = opsWindow(r)
  return w.end.getTime() - w.start.getTime() >= DAY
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

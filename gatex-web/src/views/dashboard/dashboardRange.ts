/**
 * The window of the platform dashboard and its conversion to what each backend reads.
 *
 * One page window is [start, end), to the minute, in the browser's time zone (the zone http.ts sends as
 * `timezone` with every GET). The two backends read it differently:
 *  - GateX's dashboard reads (api/dashboardAdmin.ts) take the window as it is: `start_time`, `end_time`, half-open.
 *  - upstream's dashboard reads (api/adminDashboard.ts) take WHOLE DAYS, `start_date` and `end_date`, the end day
 *    INCLUDED (handler/admin/dashboard_handler.go parseTimeRange: end = date + 24h).
 * So 11-20 00:00 ~ 11-21 00:00 is `start_time=2026-11-20T00:00 end_time=2026-11-21T00:00` for GateX and
 * `start_date=2026-11-20 end_date=2026-11-20` for upstream: the last instant of the window is the day before
 * its end. Where upstream's answer is hourly, `windowTrend` cuts it back to the window.
 */
import type { LocationQuery } from 'vue-router'

export type Granularity = 'hour' | 'day'

export interface DashRange {
  start: Date
  end: Date
  /** The last 24 hours up to now: refreshing moves it (and it is not kept in the address). */
  rolling: boolean
}

/** GateX: a window longer than this is a 400 GATEX_RANGE_TOO_LARGE. */
export const MAX_RANGE_DAYS = 93
/** GateX: an hourly read over more than this is a 400 GATEX_HOURLY_RANGE_TOO_LARGE. */
export const HOURLY_MAX_DAYS = 7

const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000
const pad = (n: number): string => String(n).padStart(2, '0')

const minuteOf = (d: Date): Date => new Date(Math.floor(d.getTime() / MINUTE) * MINUTE)
const startOfDay = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes())

/** `2026-11-20T14:30` of a Date in local time (the value of an `<input type="datetime-local">`). */
export function localInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** A local `YYYY-MM-DDTHH:mm` (or with a space) as a Date; null when it is not one. */
export function parseLocal(text: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(String(text ?? ''))
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]))
  return localInput(d) === `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` ? d : null
}

export function rollingRange(now = new Date()): DashRange {
  const end = minuteOf(now)
  return { start: new Date(end.getTime() - DAY), end, rolling: true }
}

export const PRESETS = ['today', 'yesterday', 'last24h', 'last7d', 'last14d', 'last30d', 'thisMonth', 'lastMonth'] as const
export type PresetKey = (typeof PRESETS)[number]

/** AIStack's eight presets (dashboard-new/page.tsx DATE_RANGE_PRESETS); a day that is over ends at the next midnight. */
export function presetRange(key: PresetKey, now = new Date()): DashRange {
  const end = minuteOf(now)
  const today = startOfDay(now)
  const fixed = (start: Date, stop: Date): DashRange => ({ start, end: stop, rolling: false })
  switch (key) {
    case 'today':
      return fixed(today, end)
    case 'yesterday':
      return fixed(addDays(today, -1), today)
    case 'last24h':
      return rollingRange(now)
    case 'last7d':
      return fixed(addDays(today, -6), end)
    case 'last14d':
      return fixed(addDays(today, -13), end)
    case 'last30d':
      return fixed(addDays(today, -29), end)
    case 'thisMonth':
      return fixed(new Date(now.getFullYear(), now.getMonth(), 1), end)
    case 'lastMonth':
      return fixed(new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 1))
  }
}

/** What is wrong with a window: its end is not after its start, or it is longer than the backend answers for. */
export function rangeIssue(r: Pick<DashRange, 'start' | 'end'>): '' | 'order' | 'long' {
  const ms = r.end.getTime() - r.start.getTime()
  if (!Number.isFinite(ms) || ms <= 0) return 'order'
  return ms > MAX_RANGE_DAYS * DAY ? 'long' : ''
}

/** An hourly read is possible for a window of at most 7 days. */
export const hourlyAllowed = (r: Pick<DashRange, 'start' | 'end'>): boolean => r.end.getTime() - r.start.getTime() <= HOURLY_MAX_DAYS * DAY

/** GateX's reads: the window as it is. */
export function gatexWindow(r: Pick<DashRange, 'start' | 'end'>): { start_time: string; end_time: string } {
  return { start_time: localInput(r.start), end_time: localInput(r.end) }
}

/** Upstream's reads: whole days; the end day is the day of the last instant of the window. */
export function upstreamDays(r: Pick<DashRange, 'start' | 'end'>): { start_date: string; end_date: string } {
  const day = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return { start_date: day(r.start), end_date: day(new Date(r.end.getTime() - 1)) }
}

/** The window as the page keeps it in its address: nothing while it is the rolling last 24 hours. */
export function rangeQuery(r: DashRange): { start?: string; end?: string } {
  return r.rolling ? {} : { start: localInput(r.start), end: localInput(r.end) }
}

/** A window from an address; an absent or unusable one is the rolling last 24 hours. */
export function rangeFromQuery(q: LocationQuery, now = new Date()): DashRange {
  const first = (v: unknown): string => String(Array.isArray(v) ? v[0] : (v ?? ''))
  const start = parseLocal(first(q.start))
  const end = parseLocal(first(q.end))
  if (!start || !end || rangeIssue({ start, end })) return rollingRange(now)
  return { start, end, rolling: false }
}

/** A window picked by hand is the rolling one again when it is exactly the last 24 hours up to now. */
export function pickedRange(start: Date, end: Date, now = new Date()): DashRange {
  const rolling = end.getTime() - start.getTime() === DAY && Math.abs(now.getTime() - end.getTime()) < MINUTE
  return { start, end, rolling }
}

/** `YYYY-MM-DD HH:00` (an hour bucket key of upstream's trend) as the start of that hour; null for any other key. */
function hourKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):00$/.exec(key)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4])) : null
}

/**
 * Upstream's hourly trend covers whole days; the buckets of the window are those whose hour has not ended
 * before the start (the first hour is kept whole) and starts before the end. A daily trend is whole days and stays so.
 */
export function windowTrend<T extends { date: string }>(points: T[], r: Pick<DashRange, 'start' | 'end'>): T[] {
  const first = Math.floor(r.start.getTime() / HOUR) * HOUR
  return points.filter((p) => {
    const t = hourKey(p.date)
    return !t || (t.getTime() >= first && t.getTime() < r.end.getTime())
  })
}

/** Every bucket key of the window, in order: the grid a trend is drawn on (a bucket without rows is empty, not missing). */
export function bucketKeys(r: Pick<DashRange, 'start' | 'end'>, granularity: Granularity): string[] {
  const keys: string[] = []
  const day = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  if (granularity === 'day') {
    const last = startOfDay(new Date(r.end.getTime() - 1))
    for (let d = startOfDay(r.start); d <= last && keys.length < 400; d = addDays(d, 1)) keys.push(day(d))
    return keys
  }
  const lastInstant = r.end.getTime() - 1
  for (let t = Math.floor(r.start.getTime() / HOUR) * HOUR; t <= lastInstant && keys.length < 400; t += HOUR) {
    const d = new Date(t)
    keys.push(`${day(d)} ${pad(d.getHours())}:00`)
  }
  return keys
}

/** `11-20 14:00` / `11-20` for an axis; a `YYYY-MM-DD` of any length is left alone when it is not a bucket key. */
export const bucketLabel = (key: string): string => (/^\d{4}-\d{2}-\d{2}/.test(key) ? key.slice(5) : key)

/** The window as text: `2026-11-20 14:30 ~ 2026-11-21 14:30`. */
export const rangeText = (r: Pick<DashRange, 'start' | 'end'>): string => `${localInput(r.start).replace('T', ' ')} ~ ${localInput(r.end).replace('T', ' ')}`

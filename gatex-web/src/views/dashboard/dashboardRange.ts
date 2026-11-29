/**
 * The window of the dashboards and its conversion to what each backend reads. EVERYTHING here is in the dashboard's
 * zone (utils/serverZone.ts: the server's), never the browser's: the preset "today", the hour a bucket belongs to,
 * the day an end falls in. Instants are plain `Date`s; only their reading as wall-clock text is zoned.
 *
 * One page window is [start, end), to the minute. The two backends read it differently:
 *  - GateX's dashboard reads (api/dashboardAdmin.ts) take the window as it is: `start_time`, `end_time`, half-open.
 *  - upstream's trend reads (api/adminDashboard.ts) take WHOLE DAYS, `start_date` and `end_date`, the end day
 *    INCLUDED (handler/admin/dashboard_handler.go parseTimeRange: end = date + 24h).
 * So 11-20 00:00 ~ 11-21 00:00 is `start_time=2026-11-20T00:00 end_time=2026-11-21T00:00` for GateX and
 * `start_date=2026-11-20 end_date=2026-11-20` for upstream: the last instant of the window is the day before
 * its end. Where upstream's answer is hourly, `windowTrend` cuts it back to the window's hours.
 */
import type { LocationQuery } from 'vue-router'
import { getZone } from '@/utils/serverZone'
import { dayText, inputText, parseWall, wallOf, wallToMs } from '@/utils/zoned'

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

const minuteOf = (d: Date): Date => new Date(Math.floor(d.getTime() / MINUTE) * MINUTE)
/** The first instant of the day, or the hour, of `ms` on the wall clock of the dashboard's zone. */
export function startOfDay(ms: number): number {
  const w = wallOf(ms, getZone())
  return wallToMs(w.y, w.mo, w.d, 0, 0, getZone())
}
export function startOfHour(ms: number): number {
  const w = wallOf(ms, getZone())
  return wallToMs(w.y, w.mo, w.d, w.h, 0, getZone())
}
/** `ms` moved by whole days on the wall clock (a day is 23 or 25 hours across a clock change). */
export function addDays(ms: number, n: number): number {
  const w = wallOf(ms, getZone())
  return wallToMs(w.y, w.mo, w.d + n, w.h, w.mi, getZone())
}

/** `2026-11-20T14:30` of a Date on the wall clock of the dashboard's zone (the value of an `<input type="datetime-local">`). */
export const localInput = (d: Date): string => inputText(d.getTime(), getZone())

/** A `YYYY-MM-DDTHH:mm` (or with a space) in the dashboard's zone as a Date; null when it is not one. */
export function parseLocal(text: string | null | undefined): Date | null {
  const ms = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/.test(String(text ?? '')) ? parseWall(text, getZone()) : null
  return ms === null ? null : new Date(ms)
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
  const today = startOfDay(now.getTime())
  const fixed = (start: number, stop: Date): DashRange => ({ start: new Date(start), end: stop, rolling: false })
  const w = wallOf(now.getTime(), getZone())
  const monthStart = (offset: number): number => wallToMs(w.y, w.mo + offset, 1, 0, 0, getZone())
  switch (key) {
    case 'today':
      return fixed(today, end)
    case 'yesterday':
      return fixed(addDays(today, -1), new Date(today))
    case 'last24h':
      return rollingRange(now)
    case 'last7d':
      return fixed(addDays(today, -6), end)
    case 'last14d':
      return fixed(addDays(today, -13), end)
    case 'last30d':
      return fixed(addDays(today, -29), end)
    case 'thisMonth':
      return fixed(monthStart(0), end)
    case 'lastMonth':
      return fixed(monthStart(-1), new Date(monthStart(0)))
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
  return { start_date: dayText(r.start.getTime(), getZone()), end_date: dayText(r.end.getTime() - 1, getZone()) }
}

/** The window as the page keeps it in its address: nothing while it is the rolling last 24 hours. */
export function rangeQuery(r: DashRange): { start?: string; end?: string } {
  return r.rolling ? {} : { start: localInput(r.start), end: localInput(r.end) }
}

/** A drill-down names its window always: `range=24h` while it is the rolling one (so it keeps rolling), else the fixed start and end. */
export function drillRangeQuery(r: DashRange): { range?: '24h'; start?: string; end?: string } {
  return r.rolling ? { range: '24h' } : { start: localInput(r.start), end: localInput(r.end) }
}

/** A window from an address (`range=24h` is the rolling one); an absent or unusable one is the rolling last 24 hours too. */
export function rangeFromQuery(q: LocationQuery, now = new Date()): DashRange {
  const first = (v: unknown): string => String(Array.isArray(v) ? v[0] : (v ?? ''))
  if (first(q.range) === '24h') return rollingRange(now)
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

/** `YYYY-MM-DD HH:00` (an hour bucket key of upstream's trend, in the dashboard's zone) as the start of that hour; null for any other key. */
function hourKey(key: string): number | null {
  return /^\d{4}-\d{2}-\d{2} \d{2}:00$/.test(key) ? parseWall(key, getZone()) : null
}

/**
 * Upstream's hourly trend covers whole days; the buckets of the window are those whose hour starts at or after the
 * hour the window starts in (that first hour is kept whole) and before the end. A daily trend is whole days and stays so.
 */
export function windowTrend<T extends { date: string }>(points: T[], r: Pick<DashRange, 'start' | 'end'>): T[] {
  const first = startOfHour(r.start.getTime())
  return points.filter((p) => {
    const t = hourKey(p.date)
    return t === null || (t >= first && t < r.end.getTime())
  })
}

/** Every bucket key of the window, in order: the grid a trend is drawn on (a bucket without rows is empty, not missing). */
export function bucketKeys(r: Pick<DashRange, 'start' | 'end'>, granularity: Granularity): string[] {
  const keys: string[] = []
  const zone = getZone()
  const lastInstant = r.end.getTime() - 1
  if (granularity === 'day') {
    for (let d = startOfDay(r.start.getTime()); d <= lastInstant && keys.length < 400; d = addDays(d, 1)) keys.push(dayText(d, zone))
    return keys
  }
  for (let t = startOfHour(r.start.getTime()); t <= lastInstant && keys.length < 400; t += HOUR) keys.push(`${dayText(t, zone)} ${String(wallOf(t, zone).h).padStart(2, '0')}:00`)
  return keys
}

/** `11-20 14:00` / `11-20` for an axis; a `YYYY-MM-DD` of any length is left alone when it is not a bucket key. */
export const bucketLabel = (key: string): string => (/^\d{4}-\d{2}-\d{2}/.test(key) ? key.slice(5) : key)

export interface PreviousWindow {
  start: Date
  end: Date
  /**
   * How AIStack names it: `sameTime` (较昨日同期: today so far against yesterday up to the same time), `previousDay` (较前一日: one
   * whole day), `previousSame` (较上期同期: several days, the last one partial), `previous` (较上期: whole days, or a window from some minute).
   */
  label: 'sameTime' | 'previousDay' | 'previousSame' | 'previous'
}

/**
 * The window the figures of `r` are compared with, exactly comparable: the same length, the same alignment.
 *  - A window that starts at midnight spans N whole or partial days: it is moved back N days on the wall clock, both ends
 *    (today so far is yesterday up to the same time; yesterday, the day before; the last 7 days, the 7 before, up to the same
 *    time of day). A window of whole days ends where the next one begins; one that ends mid-day leaves the rest of that day out.
 *  - Any other window (a rolling 24 hours, a start at some minute) is the same length straight before its start.
 * GateX's reads take both to the minute, so nothing is approximate.
 */
export function previousWindow(r: Pick<DashRange, 'start' | 'end'>): PreviousWindow {
  const s = r.start.getTime()
  const e = r.end.getTime()
  if (startOfDay(s) === s) {
    const days = Math.max(1, bucketKeys(r, 'day').length)
    const partial = e !== addDays(s, days)
    const label = days === 1 ? (partial ? 'sameTime' : 'previousDay') : partial ? 'previousSame' : 'previous'
    return { start: new Date(addDays(s, -days)), end: new Date(addDays(e, -days)), label }
  }
  return { start: new Date(s - (e - s)), end: new Date(s), label: 'previous' }
}

/** The presets that run up to now: they are read again up to the new now when the page refreshes. */
const OPEN_PRESETS: readonly PresetKey[] = ['today', 'last7d', 'last14d', 'last30d', 'thisMonth']

/** The preset a window is (same start; an open preset ends today, a closed one ends where the preset does; `last24h` is the rolling one), else null. */
export function matchPreset(r: DashRange, now = new Date()): PresetKey | null {
  for (const key of PRESETS) {
    if (key === 'last24h') {
      if (r.rolling) return key
      continue
    }
    const p = presetRange(key, now)
    if (r.start.getTime() !== p.start.getTime()) continue
    if (OPEN_PRESETS.includes(key) ? r.end.getTime() > r.start.getTime() && r.end.getTime() <= p.end.getTime() + MINUTE && dayText(r.end.getTime() - 1, getZone()) === dayText(now.getTime(), getZone()) : r.end.getTime() === p.end.getTime()) return key
  }
  return null
}

/** The window of a refresh: the rolling one moves to now, an open preset ("today") reaches the new now, any other stays. */
export function refreshedRange(r: DashRange, now = new Date()): DashRange {
  if (r.rolling) return rollingRange(now)
  const key = matchPreset(r, now)
  return key && OPEN_PRESETS.includes(key) ? presetRange(key, now) : r
}

/**
 * The window one period earlier (`-1`) or later (`1`), the arrows of the filter bar. A window from midnight moves by the
 * days it spans (a partial last day, today so far, gives way to the whole days before; later it is cut at now); any other
 * window moves by its own length. Later than now there is nothing: null (the arrow is disabled).
 */
export function shiftRange(r: DashRange, dir: -1 | 1, now = new Date()): DashRange | null {
  const s = r.start.getTime()
  const e = r.end.getTime()
  const nowMinute = minuteOf(now).getTime()
  if (startOfDay(s) === s) {
    const days = Math.max(1, bucketKeys(r, 'day').length)
    if (dir < 0) return pickedRange(new Date(addDays(s, -days)), new Date(s), now)
    const start = addDays(s, days)
    if (start >= nowMinute) return null
    return pickedRange(new Date(start), new Date(Math.min(addDays(start, days), nowMinute)), now)
  }
  const len = e - s
  if (dir < 0) return pickedRange(new Date(s - len), new Date(s), now)
  if (e >= nowMinute) return null
  return pickedRange(new Date(e), new Date(Math.min(e + len, nowMinute)), now)
}

/** The window of two picked days (`YYYY-MM-DD`, the end day included): from the first midnight to the next one after the last day, or to now when that day is today. Null for a text that is not a day. */
export function dayRange(from: string, to: string, now = new Date()): DashRange | null {
  const parse = (text: string): { y: number; mo: number; d: number } | null => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
    return m ? { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]) } : null
  }
  const a = parse(from)
  const b = parse(to)
  if (!a || !b) return null
  const start = wallToMs(a.y, a.mo, a.d, 0, 0, getZone())
  const nextMidnight = wallToMs(b.y, b.mo, b.d + 1, 0, 0, getZone())
  // The last day being today (or later): up to now, as the presets are.
  return pickedRange(new Date(start), new Date(nextMidnight > now.getTime() ? Math.max(minuteOf(now).getTime(), start) : nextMidnight), now)
}

/** The window as text: `2026-11-20 14:30 ~ 2026-11-21 14:30`. */
export const rangeText = (r: Pick<DashRange, 'start' | 'end'>): string => `${localInput(r.start).replace('T', ' ')} ~ ${localInput(r.end).replace('T', ' ')}`

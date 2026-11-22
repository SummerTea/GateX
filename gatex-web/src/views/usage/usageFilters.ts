import type { UsageErrorParams, UsageFilterParams } from '@/api/usageRecords'
import { REQUEST_TYPES, USAGE_ERROR_CATEGORIES } from '@/api/usageRecords'
import { formatDate } from '@/components/house'
import { boolField, dateRangeField, enumField, idField, numberField, textField, type FilterValues } from '@/composables/listFields'

/** The filters of the call list; the key is also the URL key. */
export const usageFields = {
  range: dateRangeField(),
  key: idField(),
  model: textField('', { maxLength: 100 }),
  kind: enumField(REQUEST_TYPES),
  billing: enumField(['0', '1'] as const)
}
export type UsageFilterValues = FilterValues<typeof usageFields>

/** The filters of the error list. */
export const errorFields = {
  range: dateRangeField(),
  key: idField(),
  model: textField('', { maxLength: 100 }),
  status: numberField({ min: 100, max: 599, int: true }),
  category: enumField(USAGE_ERROR_CATEGORIES)
}
export type ErrorFilterValues = FilterValues<typeof errorFields>

/** No date range chosen: the last seven days, as upstream's own usage page does. */
export const DEFAULT_RANGE_DAYS = 7

/** Local midnight of a `YYYY-MM-DD` day, or null when it is not one. */
function dayOf(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

/**
 * The range the requests carry. Nothing chosen: the last seven days up to today. Only the end chosen (a
 * hand-written URL): the seven days ending there, never a start after the end. Only the start chosen:
 * from there to today, or that single day when it lies in the future.
 */
export function effectiveRange(r: { from: string; to: string }): { from: string; to: string } {
  if (r.from && r.to) return r
  const today = new Date()
  if (r.from) {
    const start = dayOf(r.from)
    return { from: r.from, to: start && start.getTime() > today.getTime() ? r.from : formatDate(today) }
  }
  const end = (r.to && dayOf(r.to)) || today
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (DEFAULT_RANGE_DAYS - 1))
  return { from: formatDate(start), to: r.to || formatDate(end) }
}

/** 流式 / 非流式 as a URL value. */
export const STREAM_VALUES = ['1', '0'] as const
const BILLING_VALUES = ['0', '1'] as const

/**
 * The filters of the team list (GET /gatex/team/teams/:id/usage-records). `team` unset = the actor's own
 * team. `model` and `request` are exact matches on the server.
 */
export const teamUsageFields = {
  team: idField(),
  subtree: boolField(),
  range: dateRangeField(),
  member: idField(),
  model: textField('', { maxLength: 200 }),
  request: textField('', { maxLength: 255 }),
  stream: enumField(STREAM_VALUES),
  billing: enumField(BILLING_VALUES)
}
export type TeamUsageFilterValues = FilterValues<typeof teamUsageFields>

/** The filters of the platform-wide list (upstream GET /admin/usage). */
export const platformUsageFields = {
  range: dateRangeField(),
  user: idField(),
  key: idField(),
  account: idField(),
  model: textField('', { maxLength: 200 }),
  request: textField('', { maxLength: 255 }),
  stream: enumField(STREAM_VALUES),
  billing: enumField(BILLING_VALUES)
}
export type PlatformUsageFilterValues = FilterValues<typeof platformUsageFields>

/** usage.MaxRange: the team endpoints refuse more than 93 days; the dates are inclusive. */
export const TEAM_RANGE_MAX_DAYS = 93

/** Inclusive number of days of a `YYYY-MM-DD` pair. */
export function rangeDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1
}

export const browserTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'
  } catch {
    return 'Asia/Shanghai'
  }
}

/** The query of /usage and /usage/stats for the applied filters (the end day is inclusive on the server). */
export function toUsageParams(f: UsageFilterValues): UsageFilterParams {
  const { from, to } = effectiveRange(f.range)
  return {
    start_date: from,
    end_date: to,
    timezone: browserTimezone(),
    api_key_id: f.key ?? undefined,
    model: f.model.trim() || undefined,
    request_type: f.kind || undefined,
    billing_type: f.billing === '' ? undefined : Number(f.billing)
  }
}

export function toErrorParams(f: ErrorFilterValues): UsageErrorParams {
  const { from, to } = effectiveRange(f.range)
  return {
    start_date: from,
    end_date: to,
    timezone: browserTimezone(),
    api_key_id: f.key ?? undefined,
    model: f.model.trim() || undefined,
    status_code: f.status ?? undefined,
    category: f.category || undefined
  }
}

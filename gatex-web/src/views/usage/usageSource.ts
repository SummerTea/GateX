import {
  getAdminUsageStats,
  getTeamUsageRecord,
  getUsageRecord,
  getUsageStats,
  fromTeamRecord,
  listAdminUsage,
  listTeamUsageRecords,
  listUsageRecords,
  type AdminUsageFilterParams,
  type TeamUsageRecordParams,
  type UsageRecord
} from '@/api/usageRecords'
import { teamUsage } from '@/api/team'
import { createNativeResolver, resolvedName } from '@/composables/nativeUsers'
import { i18n } from '@/i18n'
import {
  browserTimezone,
  effectiveRange,
  rangeDays,
  TEAM_RANGE_MAX_DAYS,
  toUsageParams,
  type PlatformUsageFilterValues,
  type TeamUsageFilterValues,
  type UsageFilterValues
} from './usageFilters'

export interface UsageListQuery<V = UsageFilterValues> {
  page: number
  pageSize: number
  /** Cursor sources: the keyset cursor of the page (null = first). */
  cursor: string | null
  sort: { by: string; order: 'asc' | 'desc' }
  filters: V
  signal: AbortSignal
}

/** The numbers of the stats strip. */
export interface UsageSummary {
  requests: number
  tokens: number
  /** What was charged, USD. */
  cost: number
  /** Average duration; absent when the source has none. */
  durationMs?: number
  /** Members counted (team list). */
  members?: number
}

/** Columns a list adds to the call table, and fields it adds to the detail and the export. */
export type UsageExtraColumn = 'member' | 'team' | 'user' | 'account'

/**
 * Where a call list gets its data. The panel, table, export and detail drawer know only this interface,
 * so the own list, the team list (keyset cursor) and the platform-wide list are three sources, not three pages.
 * `V` is the value type of the list's filters (each list has its own filter bar and URL keys).
 */
export interface UsageSource<V = UsageFilterValues> {
  /** `page`: page numbers and an exact total; `cursor`: next/previous with `nextCursor`, total unknown. */
  paging: 'page' | 'cursor'
  list(q: UsageListQuery<V>): Promise<{ items: UsageRecord[]; total?: number; nextCursor?: string | null }>
  /**
   * Summary of the filtered range; absent = no stats strip. `null` = the summary endpoint cannot apply the
   * filters in use, so the strip says "not applicable" instead of showing numbers of a wider set.
   */
  stats?(filters: V, signal: AbortSignal): Promise<UsageSummary | null>
  /** One record by id (the detail drawer refreshes from it). */
  detail?(id: number, signal: AbortSignal): Promise<UsageRecord>
  /** Every row is a call of the signed-in member (the own list). */
  ownRecords?: boolean
  /** Columns beyond the common ones. */
  columns?: UsageExtraColumn[]
  /** The detail also names the upstream endpoint and model that served the call (platform administrator only). */
  showUpstream?: boolean
  /** Largest page the server accepts (the export pages with it). */
  maxPageSize: number
  /** The date range the requests carry for these filters (the export names its file after it). */
  range(filters: V): { from: string; to: string }
}

/** The signed-in member's own records: upstream's user endpoints, page-number paging. */
export const ownUsageSource: UsageSource<UsageFilterValues> = {
  paging: 'page',
  ownRecords: true,
  maxPageSize: 1000,
  async list(q) {
    const res = await listUsageRecords(
      { ...toUsageParams(q.filters), page: q.page, page_size: q.pageSize, sort_by: q.sort.by, sort_order: q.sort.order },
      q.signal
    )
    return { items: res.items, total: res.total }
  },
  async stats(filters, signal) {
    const s = await getUsageStats(toUsageParams(filters), signal)
    return { requests: s.total_requests, tokens: s.total_tokens, cost: s.total_actual_cost, durationMs: s.average_duration_ms }
  },
  detail: (id, signal) => getUsageRecord(id, signal),
  range: (filters) => effectiveRange(filters.range)
}

const streamOf = (v: '1' | '0' | ''): boolean | undefined => (v === '' ? undefined : v === '1')
const billingOf = (v: '0' | '1' | ''): number | undefined => (v === '' ? undefined : Number(v))

/** The range of a team request, refused here when the server would refuse it (a deep link can carry any range). */
function teamRange(filters: TeamUsageFilterValues): { from: string; to: string } {
  const r = effectiveRange(filters.range)
  if (r.from > r.to) throw { message: i18n.global.t('team.usage.rangeInverted') }
  if (rangeDays(r.from, r.to) > TEAM_RANGE_MAX_DAYS) throw { message: i18n.global.t('team.usage.rangeTooLarge', { max: TEAM_RANGE_MAX_DAYS }) }
  return r
}

export function toTeamRecordParams(f: TeamUsageFilterValues): TeamUsageRecordParams {
  const { from, to } = teamRange(f)
  return {
    start: from,
    end: to,
    timezone: browserTimezone(),
    subtree: f.subtree || undefined,
    member_id: f.member ?? undefined,
    model: f.model.trim() || undefined,
    request_id: f.request.trim() || undefined,
    stream: streamOf(f.stream),
    billing_type: billingOf(f.billing)
  }
}

/**
 * The records of a team (and, with 含下级, of its descendants): GateX's team endpoint, keyset cursor paging.
 * `ownTeamId` is the team used while the filter names none.
 *
 * The summary is GET /teams/:id/usage for the same team, subtree flag and range. That endpoint knows no
 * member, model, request-id, stream or billing filter, so with any of them set there is no summary (`null`).
 */
export function teamUsageSource(ownTeamId: () => number): UsageSource<TeamUsageFilterValues> {
  const teamOf = (f: TeamUsageFilterValues): number => f.team ?? ownTeamId()
  return {
    paging: 'cursor',
    maxPageSize: 100,
    columns: ['member', 'team'],
    async list(q) {
      const res = await listTeamUsageRecords(
        teamOf(q.filters),
        { ...toTeamRecordParams(q.filters), sort_order: q.sort.order, cursor: q.cursor ?? undefined, page_size: Math.min(q.pageSize, 100) },
        q.signal
      )
      return { items: res.items.map(fromTeamRecord), nextCursor: res.has_more && res.next_cursor ? res.next_cursor : null }
    },
    async stats(f, signal) {
      if (f.member !== null || f.model.trim() || f.request.trim() || f.stream !== '' || f.billing !== '') return null
      const { from, to } = teamRange(f)
      const u = await teamUsage(teamOf(f), { start: from, end: to, subtree: f.subtree }, signal)
      return { requests: u.requests, tokens: u.total_tokens, cost: u.total_cost, members: u.member_count }
    },
    detail: (id, signal) => getTeamUsageRecord(id, signal),
    range: (f) => effectiveRange(f.range)
  }
}

export function toPlatformParams(f: PlatformUsageFilterValues): AdminUsageFilterParams {
  const { from, to } = effectiveRange(f.range)
  return {
    start_date: from,
    end_date: to,
    timezone: browserTimezone(),
    user_id: f.user ?? undefined,
    api_key_id: f.key ?? undefined,
    account_id: f.account ?? undefined,
    model: f.model.trim() || undefined,
    stream: streamOf(f.stream),
    billing_type: billingOf(f.billing)
  }
}

/**
 * Every record of the platform: upstream's admin usage log (platform administrator only), page-number paging.
 * It has no single-record endpoint, so the drawer shows the row. /admin/usage/stats has no request-id filter:
 * no summary while one is set.
 *
 * The total: without `exact_total` the endpoint answers only "this page and one more" (seen on a real
 * server: 4 for 11 rows at 3 a page), and with it every request pays a count over the filtered set. So the
 * count is asked for once per query, on its first page, and that total is reused while paging through the
 * same filters (the list's pager and the export alike); a later page whose query has no known total (a
 * reload in the middle) asks again. One source per list: it remembers the last total.
 */
export function platformUsageSource(): UsageSource<PlatformUsageFilterValues> {
  let known: { query: string; total: number } | null = null
  /**
   * Upstream's rows name the upstream user (a synthetic `<team code>-<e-mail>` address). Each page read is
   * followed by the resolve of that page's user ids: de-duplicated, ids answered in the last five minutes
   * are not asked again, at most 200 ids per request. A list page (20 to 50 rows) is one request; an export
   * page (1000 rows) is at most five, one after the other. Never a request per row.
   * When the resolve fails the page is still shown, with the upstream addresses; its rows are marked
   * (`whoFailed`) so the list can say so and the export does not pass them off as "no such person".
   */
  const resolver = createNativeResolver()
  async function withPeople(items: UsageRecord[], signal: AbortSignal): Promise<UsageRecord[]> {
    try {
      const people = await resolver.resolve(items.map((r) => r.user?.id), signal)
      return items.map((r) => {
        const p = r.user ? people.get(r.user.id) : null
        return p ? { ...r, who: { name: resolvedName(p), email: p.person.email, team_code: p.team.code, team_name: p.team.name, member_status: p.member_status } } : r
      })
    } catch (e) {
      if (signal.aborted) throw e
      return items.map((r) => (r.user ? { ...r, whoFailed: true } : r))
    }
  }
  return {
    paging: 'page',
    maxPageSize: 1000,
    columns: ['user', 'account'],
    showUpstream: true,
    async list(q) {
      const filters = { ...toPlatformParams(q.filters), request_id: q.filters.request.trim() || undefined }
      const query = JSON.stringify(filters)
      const reuse = q.page > 1 && known?.query === query ? known.total : null
      const res = await listAdminUsage(
        { ...filters, exact_total: reuse === null ? true : undefined, page: q.page, page_size: q.pageSize, sort_by: q.sort.by, sort_order: q.sort.order },
        q.signal
      )
      if (reuse === null) known = { query, total: res.total }
      return { items: await withPeople(res.items, q.signal), total: reuse ?? res.total }
    },
    async stats(f, signal) {
      if (f.request.trim()) return null
      const s = await getAdminUsageStats(toPlatformParams(f), signal)
      return { requests: s.total_requests, tokens: s.total_tokens, cost: s.total_actual_cost, durationMs: s.average_duration_ms }
    },
    range: (f) => effectiveRange(f.range)
  }
}

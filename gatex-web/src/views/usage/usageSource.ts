import { getUsageRecord, getUsageStats, listUsageRecords, type UsageRecord, type UsageStats } from '@/api/usageRecords'
import { toUsageParams, type UsageFilterValues } from './usageFilters'

export interface UsageListQuery {
  page: number
  pageSize: number
  /** Cursor sources: the keyset cursor of the page (null = first). */
  cursor: string | null
  sort: { by: string; order: 'asc' | 'desc' }
  filters: UsageFilterValues
  signal: AbortSignal
}

/**
 * Where a call list gets its data. The panel, filter bar, table, export and detail drawer know only this
 * interface, so the team-scoped list (keyset `cursor` pagination) and a platform-wide list are another
 * source, not another page.
 */
export interface UsageSource {
  /** `page`: page numbers and an exact total; `cursor`: next/previous with `nextCursor`, total unknown. */
  paging: 'page' | 'cursor'
  list(q: UsageListQuery): Promise<{ items: UsageRecord[]; total?: number; nextCursor?: string | null }>
  /** Summary of the filtered range (requests, tokens, cost); absent = no stats strip. */
  stats?(filters: UsageFilterValues, signal: AbortSignal): Promise<UsageStats>
  /** One record by id (the detail drawer refreshes from it). */
  detail?(id: number, signal: AbortSignal): Promise<UsageRecord>
  /** The detail also names the upstream endpoint that served the call (operator views; never a member's own records). */
  showUpstreamEndpoint?: boolean
  /** Largest page the server accepts (the export pages with it). */
  maxPageSize: number
}

/** The signed-in member's own records: upstream's user endpoints, page-number paging. */
export const ownUsageSource: UsageSource = {
  paging: 'page',
  maxPageSize: 1000,
  async list(q) {
    const res = await listUsageRecords(
      { ...toUsageParams(q.filters), page: q.page, page_size: q.pageSize, sort_by: q.sort.by, sort_order: q.sort.order },
      q.signal
    )
    return { items: res.items, total: res.total }
  },
  stats: (filters, signal) => getUsageStats(toUsageParams(filters), signal),
  detail: (id, signal) => getUsageRecord(id, signal)
}

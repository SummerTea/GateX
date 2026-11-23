import type { OpsErrorDistribution } from '@/api/ops'

/** The four groups of the error distribution (upstream's own split of the status codes). */
export const ERROR_CATEGORIES = ['upstream', 'client', 'system', 'other'] as const
export type ErrorCategory = (typeof ERROR_CATEGORIES)[number]

/** 502, 503 and 504 are the upstream's; 4xx are the client's; 500 is the system's; anything else is "other". */
export function categoryOf(status: number): ErrorCategory {
  if (status === 502 || status === 503 || status === 504) return 'upstream'
  if (status >= 400 && status < 500) return 'client'
  if (status === 500) return 'system'
  return 'other'
}

export interface CategoryCount {
  category: ErrorCategory
  /** Errors that count against the SLA (business-limited ones are left out). */
  count: number
  /** The status codes behind the count, ascending: what a click on the category asks the list for. */
  codes: number[]
}

/** The categories that have errors, biggest first. */
export function categorise(d: OpsErrorDistribution | null | undefined): CategoryCount[] {
  const by = new Map<ErrorCategory, CategoryCount>()
  for (const item of d?.items ?? []) {
    const code = Number(item.status_code)
    const count = Number(item.sla)
    if (!Number.isFinite(code) || !Number.isFinite(count) || count <= 0) continue
    const cat = categoryOf(code)
    const row = by.get(cat) ?? { category: cat, count: 0, codes: [] }
    row.count += count
    row.codes.push(code)
    by.set(cat, row)
  }
  return [...by.values()].map((r) => ({ ...r, codes: r.codes.sort((a, b) => a - b) })).sort((a, b) => b.count - a.count)
}

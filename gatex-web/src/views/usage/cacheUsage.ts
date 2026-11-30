import type { UsageRecord } from '@/api/usageRecords'
import { formatHitRate } from '@/components/house/format'

/**
 * The prompt cache of one call. GateX (sub2api) stores `input_tokens` WITHOUT the cache: an upstream prompt of
 * 536,003 tokens of which 535,296 came from the cache is stored as input 707 and cache read 535,296. All the input of
 * the call is therefore the uncached part plus what was read from and written to the cache.
 */
export interface CacheUsage {
  /** Input that came from the cache (`cache_read_tokens`). */
  read: number
  /** Input written to the cache (`cache_creation_tokens`). */
  write: number
  /** Input neither read from nor written to the cache (`input_tokens` as stored). */
  uncached: number
  /** All the input: uncached + read + write. */
  total: number
  /** read / total, 0–100; null when there was no input. */
  ratio: number | null
}

const count = (n: number | null | undefined): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0)

export function cacheUsage(r: Pick<UsageRecord, 'input_tokens' | 'cache_read_tokens' | 'cache_creation_tokens'>): CacheUsage {
  const read = count(r.cache_read_tokens)
  const write = count(r.cache_creation_tokens)
  const uncached = count(r.input_tokens)
  const total = uncached + read + write
  return { read, write, uncached, total, ratio: total > 0 ? (read / total) * 100 : null }
}

/** The call read from or wrote to the cache. */
export const usedCache = (c: CacheUsage): boolean => c.read > 0 || c.write > 0

/**
 * The hit rate as shown: one decimal; 0% and 100% only when exact (nothing read; nothing but reads), so a rate that
 * rounds to either end shows 0.1% or 99.9%. '' when there was no input.
 */
export const hitRateText = (c: CacheUsage): string => formatHitRate(c.ratio)

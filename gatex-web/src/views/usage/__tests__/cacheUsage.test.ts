import { describe, expect, it } from 'vitest'
import { cacheUsage, hitRateText, usedCache } from '../cacheUsage'

const row = (input_tokens: number, cache_read_tokens: number, cache_creation_tokens: number) => ({ input_tokens, cache_read_tokens, cache_creation_tokens })

describe('cacheUsage: the input of a call, the cache included', () => {
  it('no input at all: no rate', () => {
    const c = cacheUsage(row(0, 0, 0))
    expect(c).toEqual({ read: 0, write: 0, uncached: 0, total: 0, ratio: null })
    expect(usedCache(c)).toBe(false)
    expect(hitRateText(c)).toBe('')
  })

  it('no cache: all the input is uncached, 0%', () => {
    const c = cacheUsage(row(707, 0, 0))
    expect(c).toMatchObject({ uncached: 707, total: 707, ratio: 0 })
    expect(usedCache(c)).toBe(false)
    expect(hitRateText(c)).toBe('0%')
  })

  it('read only: the stored input excludes the cache (upstream 536,003 with 535,296 cached is stored as 707)', () => {
    const c = cacheUsage(row(707, 535_296, 0))
    expect(c).toMatchObject({ read: 535_296, write: 0, uncached: 707, total: 536_003 })
    expect(c.ratio).toBeCloseTo(99.868, 3)
    expect(usedCache(c)).toBe(true)
    expect(hitRateText(c)).toBe('99.9%')
  })

  it('write only: the cache was used, nothing came from it', () => {
    const c = cacheUsage(row(100, 0, 900))
    expect(c).toMatchObject({ read: 0, write: 900, uncached: 100, total: 1000, ratio: 0 })
    expect(usedCache(c)).toBe(true)
    expect(hitRateText(c)).toBe('0%')
  })

  it('read and write: both count in the total', () => {
    const c = cacheUsage(row(100, 600, 300))
    expect(c).toMatchObject({ read: 600, write: 300, uncached: 100, total: 1000 })
    expect(hitRateText(c)).toBe('60.0%')
  })

  it('one decimal; 100% only when the input is all reads, 0% only when nothing was read', () => {
    expect(hitRateText(cacheUsage(row(7254, 2746, 0)))).toBe('27.5%')
    expect(hitRateText(cacheUsage(row(7, 9987, 6)))).toBe('99.9%')
    // 99.96% rounds to 100.0 but 4 tokens were not from the cache
    expect(hitRateText(cacheUsage(row(4, 9996, 0)))).toBe('99.9%')
    expect(hitRateText(cacheUsage(row(0, 9996, 4)))).toBe('99.9%')
    expect(hitRateText(cacheUsage(row(0, 500, 0)))).toBe('100%')
    // 0.01% rounds to 0.0 but one token came from the cache
    expect(hitRateText(cacheUsage(row(9999, 1, 0)))).toBe('0.1%')
  })

  it('a missing or negative count is none', () => {
    const c = cacheUsage({ input_tokens: -5, cache_read_tokens: Number.NaN, cache_creation_tokens: undefined as unknown as number })
    expect(c).toEqual({ read: 0, write: 0, uncached: 0, total: 0, ratio: null })
  })
})

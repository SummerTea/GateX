import { describe, expect, it } from 'vitest'
import { bucketKeys, gatexWindow, hourlyAllowed, pickedRange, presetRange, rangeFromQuery, rangeIssue, rangeQuery, rollingRange, upstreamDays, windowTrend } from '../dashboardRange'
import { latencyRows, rateRow, sumTrend, trendRows } from '../dashboardMetrics'

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi)

describe('one window, two backends', () => {
  it('11-20 00:00 ~ 11-21 00:00: GateX takes it as it is, upstream takes only 11-20 (its end day is included)', () => {
    const r = { start: at(2026, 11, 20), end: at(2026, 11, 21) }
    expect(gatexWindow(r)).toEqual({ start_time: '2026-11-20T00:00', end_time: '2026-11-21T00:00' })
    expect(upstreamDays(r)).toEqual({ start_date: '2026-11-20', end_date: '2026-11-20' })
  })

  it('a window that does not end at midnight reaches the day it ends in', () => {
    const r = { start: at(2026, 11, 20, 14, 30), end: at(2026, 11, 21, 14, 30) }
    expect(gatexWindow(r)).toEqual({ start_time: '2026-11-20T14:30', end_time: '2026-11-21T14:30' })
    expect(upstreamDays(r)).toEqual({ start_date: '2026-11-20', end_date: '2026-11-21' })
  })

  it('a window ending one minute after midnight needs the next day; one ending at 23:59 does not', () => {
    expect(upstreamDays({ start: at(2026, 11, 20), end: at(2026, 11, 21, 0, 1) }).end_date).toBe('2026-11-21')
    expect(upstreamDays({ start: at(2026, 11, 20), end: at(2026, 11, 20, 23, 59) }).end_date).toBe('2026-11-20')
  })

  it('upstream hourly buckets are cut to the window: the first hour whole, the end exclusive', () => {
    const points = ['2026-11-20 09:00', '2026-11-20 14:00', '2026-11-20 15:00', '2026-11-21 14:00', '2026-11-21 15:00'].map((date) => ({ date }))
    const r = { start: at(2026, 11, 20, 14, 30), end: at(2026, 11, 21, 14, 30) }
    expect(windowTrend(points, r).map((p) => p.date)).toEqual(['2026-11-20 14:00', '2026-11-20 15:00', '2026-11-21 14:00'])
    // daily buckets are whole days and stay
    expect(windowTrend([{ date: '2026-11-20' }, { date: '2026-11-21' }], r)).toHaveLength(2)
  })

  it('the grid of a window: every hour (or day) of it, the end exclusive', () => {
    expect(bucketKeys({ start: at(2026, 11, 20, 22, 30), end: at(2026, 11, 21, 1, 0) }, 'hour')).toEqual(['2026-11-20 22:00', '2026-11-20 23:00', '2026-11-21 00:00'])
    expect(bucketKeys({ start: at(2026, 11, 20), end: at(2026, 11, 22) }, 'day')).toEqual(['2026-11-20', '2026-11-21'])
  })
})

describe('the window and its limits', () => {
  it('hours only for at most seven days; at most 93 days; the end after the start', () => {
    expect(hourlyAllowed({ start: at(2026, 11, 1), end: at(2026, 11, 8) })).toBe(true)
    expect(hourlyAllowed({ start: at(2026, 11, 1), end: at(2026, 11, 8, 0, 1) })).toBe(false)
    expect(rangeIssue({ start: at(2026, 7, 1), end: at(2026, 11, 2) })).toBe('long')
    expect(rangeIssue({ start: at(2026, 8, 1), end: at(2026, 11, 2) })).toBe('')
    expect(rangeIssue({ start: at(2026, 11, 2), end: at(2026, 11, 2) })).toBe('order')
    expect(rangeIssue({ start: at(2026, 11, 1), end: at(2026, 11, 2) })).toBe('')
  })

  it('presets: yesterday ends at today midnight, last 7 days starts six days back, last 24 hours rolls', () => {
    const now = at(2026, 11, 23, 11, 2)
    expect(presetRange('yesterday', now)).toMatchObject({ start: at(2026, 11, 22), end: at(2026, 11, 23), rolling: false })
    expect(presetRange('last7d', now).start).toEqual(at(2026, 11, 17))
    expect(presetRange('lastMonth', now)).toMatchObject({ start: at(2026, 10, 1), end: at(2026, 11, 1) })
    expect(presetRange('last24h', now)).toMatchObject({ start: at(2026, 11, 22, 11, 2), end: at(2026, 11, 23, 11, 2), rolling: true })
  })

  it('the address keeps a fixed window and nothing for the rolling one; an unusable one is the rolling window', () => {
    const fixed = { start: at(2026, 11, 20, 14, 30), end: at(2026, 11, 21), rolling: false }
    expect(rangeQuery(fixed)).toEqual({ start: '2026-11-20T14:30', end: '2026-11-21T00:00' })
    expect(rangeQuery(rollingRange())).toEqual({})
    expect(rangeFromQuery({ start: '2026-11-20T14:30', end: '2026-11-21T00:00' })).toMatchObject({ start: fixed.start, end: fixed.end, rolling: false })
    expect(rangeFromQuery({ start: 'nonsense', end: '2026-11-21T00:00' }).rolling).toBe(true)
    expect(rangeFromQuery({ start: '2026-11-21T00:00', end: '2026-11-20T00:00' }).rolling).toBe(true)
  })

  it('a window picked by hand that is exactly the last 24 hours up to now is the rolling one', () => {
    const now = at(2026, 11, 23, 11, 2)
    expect(pickedRange(at(2026, 11, 22, 11, 2), now, now).rolling).toBe(true)
    expect(pickedRange(at(2026, 11, 22, 11, 0), now, now).rolling).toBe(false)
  })
})

describe('the figures', () => {
  const p = (date: string, over: Record<string, number>) => ({ date, requests: 0, input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0, total_tokens: 0, cost: 0, actual_cost: 0, ...over })

  it('totals: input includes the cache, ISL and OSL are per request, the hit rate is cache read over input', () => {
    const t = sumTrend([p('a', { requests: 2, input_tokens: 600, cache_creation_tokens: 100, cache_read_tokens: 300, output_tokens: 200 }), p('b', { requests: 2, input_tokens: 400, cache_read_tokens: 100, output_tokens: 600 })])
    expect(t).toMatchObject({ requests: 4, totalInput: 1500, output: 800, total: 2300, cacheRead: 400, isl: 375, osl: 200 })
    expect(t.cacheHitRate).toBeCloseTo((400 / 1500) * 100)
  })

  it('no requests: no ISL, no OSL, hit rate 0 and never NaN', () => {
    const t = sumTrend([])
    expect(t.isl).toBeUndefined()
    expect(t.cacheHitRate).toBe(0)
  })

  it('trend rows: tokens and latency meet on the bucket key; a bucket without latency is a gap, one without anything is empty', () => {
    const rows = trendRows(['2026-11-20 09:00', '2026-11-20 10:00', '2026-11-20 11:00'], [p('2026-11-20 09:00', { requests: 1, input_tokens: 100, output_tokens: 50, cache_read_tokens: 100 })], [
      { date: '2026-11-20 09:00', average_ttft_ms: 300, ttft_sample_count: 2, average_duration_ms: 2000 },
      { date: '2026-11-20 10:00', average_ttft_ms: null, ttft_sample_count: 0, average_duration_ms: 900 },
      { date: '2026-11-20 13:00', average_ttft_ms: 999, ttft_sample_count: 1, average_duration_ms: 1 }
    ])
    expect(rows.map((r) => r.label)).toEqual(['11-20 09:00', '11-20 10:00', '11-20 11:00'])
    expect(rows[0]).toMatchObject({ totalTokens: 250, avgTtft: 300, hitRate: 50 })
    expect(rows[1]).toMatchObject({ totalTokens: 0, avgTtft: null, avgDuration: 900 })
    expect(rows[2]).toMatchObject({ totalTokens: 0, avgTtft: null })
  })

  it('percentile rows: a metric without sample has no row; the rate row keeps its descending percentiles', () => {
    const none = { sample_count: 0, avg_ms: null, p50_ms: null, p90_ms: null, p95_ms: null, p99_ms: null }
    const some = { sample_count: 5, avg_ms: 300, p50_ms: 300, p90_ms: 460, p95_ms: 1480, p99_ms: 496 }
    const rows = latencyRows({ ttft: some, tpot: none, duration: some }, { ttft: 'TTFT', tpot: 'TPOT', duration: '请求耗时' })
    expect(rows.map((r) => r.label)).toEqual(['TTFT', '请求耗时'])
    expect(rows[0].cells).toEqual(['300ms', '460ms', '1.5s', '496ms'])
    expect(rateRow({ sample_count: 0, avg: null, p50: null, p90: null, p95: null, p99: null }, 'Token/s')).toBeNull()
    expect(rateRow({ sample_count: 3, avg: 18.33, p50: 20, p90: 12, p95: 11, p99: 10.2 }, 'Token/s')?.cells).toEqual(['20.0', '12.0', '11.0', '10.2'])
  })
})

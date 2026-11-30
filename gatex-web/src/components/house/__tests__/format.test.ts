import { describe, expect, it } from 'vitest'
import { formatDateTime, formatDay, formatHitRate } from '../format'

describe('formatHitRate: 0% and 100% only when exact', () => {
  it('rounds to one decimal and keeps a rate that rounds to either end off it', () => {
    expect(formatHitRate(99.96)).toBe('99.9%')
    expect(formatHitRate(0.04)).toBe('0.1%')
    expect(formatHitRate(12.34)).toBe('12.3%')
    expect(formatHitRate(50)).toBe('50.0%')
  })
  it('exactly nothing read is 0%, exactly all read is 100%', () => {
    expect(formatHitRate(0)).toBe('0%')
    expect(formatHitRate(100)).toBe('100%')
  })
  it('no input is empty', () => {
    expect(formatHitRate(null)).toBe('')
  })
  it('a number that is not a rate: NaN is empty, a negative is 0%', () => {
    expect(formatHitRate(NaN)).toBe('')
    expect(formatHitRate(-1)).toBe('0%')
  })
})

describe('formatDateTime: the time of a record', () => {
  it('is local time to the second, zero-padded', () => {
    const d = new Date(2026, 0, 5, 7, 4, 9, 950)
    expect(formatDateTime(d.toISOString())).toBe('2026-01-05 07:04:09')
    expect(formatDateTime(new Date(2026, 10, 30, 23, 59, 59).toISOString())).toBe('2026-11-30 23:59:59')
  })

  it('is empty for nothing and for what is not a time', () => {
    expect(formatDateTime(null)).toBe('')
    expect(formatDateTime(undefined)).toBe('')
    expect(formatDateTime('')).toBe('')
    expect(formatDateTime('not a time')).toBe('')
  })

  it('the day of it stays the date alone', () => {
    expect(formatDay(new Date(2026, 0, 5, 7, 4, 9).toISOString())).toBe('2026-01-05')
    expect(formatDay(null)).toBe('')
  })
})

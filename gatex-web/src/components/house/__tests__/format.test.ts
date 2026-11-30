import { describe, expect, it } from 'vitest'
import { formatDateTime, formatDay } from '../format'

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

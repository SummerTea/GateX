import { describe, expect, it } from 'vitest'
import { dayText, inputText, isZone, offsetLabel, parseWall, secondText, wallOf, wallToMs } from '../zoned'

describe('wall-clock time in a zone', () => {
  it('names the same instant on each zone\'s clock', () => {
    const t = Date.UTC(2026, 10, 20, 18, 30) // 18:30 UTC
    expect(inputText(t, 'UTC')).toBe('2026-11-20T18:30')
    expect(inputText(t, 'Asia/Shanghai')).toBe('2026-11-21T02:30')
    expect(inputText(t, 'Asia/Kolkata')).toBe('2026-11-21T00:00')
    expect(inputText(t, 'America/Los_Angeles')).toBe('2026-11-20T10:30')
    expect(dayText(t, 'Asia/Kathmandu')).toBe('2026-11-21')
  })

  it('a record time is to the second, on the zone\'s clock', () => {
    const t = Date.UTC(2026, 10, 20, 18, 30, 7, 900)
    expect(secondText(t, 'UTC')).toBe('2026-11-20 18:30:07')
    expect(secondText(t, 'Asia/Kolkata')).toBe('2026-11-21 00:00:07')
    expect(secondText(t, 'Asia/Kathmandu')).toBe('2026-11-21 00:15:07')
    // before 1970 the second is counted the same way
    expect(secondText(Date.UTC(1969, 11, 31, 23, 59, 58), 'UTC')).toBe('1969-12-31 23:59:58')
  })

  it('a wall time is one instant, and back (half-hour and quarter-hour zones included)', () => {
    for (const zone of ['UTC', 'Asia/Kolkata', 'Asia/Kathmandu', 'America/Los_Angeles', 'Australia/Lord_Howe']) {
      const ms = wallToMs(2026, 11, 20, 14, 30, zone)
      expect(wallOf(ms, zone)).toEqual({ y: 2026, mo: 11, d: 20, h: 14, mi: 30 })
    }
    expect(wallToMs(2026, 11, 20, 14, 30, 'Asia/Kolkata')).toBe(Date.UTC(2026, 10, 20, 9, 0))
  })

  it('midnight is 0, never 24; days and months overflow as the calendar does', () => {
    const ms = wallToMs(2026, 11, 20, 0, 0, 'Asia/Shanghai')
    expect(wallOf(ms, 'Asia/Shanghai').h).toBe(0)
    expect(inputText(wallToMs(2026, 12, 32, 0, 0, 'UTC'), 'UTC')).toBe('2027-01-01T00:00')
    expect(inputText(wallToMs(2026, 0, 1, 0, 0, 'UTC'), 'UTC')).toBe('2025-12-01T00:00')
  })

  it('across a clock change: the day after is the same wall time, 23 hours later; a time inside the gap does not exist', () => {
    const before = wallToMs(2026, 3, 7, 12, 0, 'America/New_York')
    const after = wallToMs(2026, 3, 8, 12, 0, 'America/New_York')
    expect(after - before).toBe(23 * 3600000)
    // 02:30 on 2026-03-08 never happens in New York
    expect(parseWall('2026-03-08T02:30', 'America/New_York')).toBeNull()
    expect(parseWall('2026-03-08T03:30', 'America/New_York')).not.toBeNull()
  })

  it('reads only real wall times', () => {
    expect(parseWall('2026-02-30T10:00', 'UTC')).toBeNull()
    expect(parseWall('2026-11-20', 'UTC')).toBe(Date.UTC(2026, 10, 20))
    expect(parseWall('nonsense', 'UTC')).toBeNull()
    expect(parseWall('2026-11-20 10:05', 'UTC')).toBe(Date.UTC(2026, 10, 20, 10, 5))
  })

  it('knows a zone when it sees one, and names an offset', () => {
    expect(isZone('Asia/Shanghai')).toBe(true)
    expect(isZone('Mars/Olympus')).toBe(false)
    expect(isZone('')).toBe(false)
    const now = Date.UTC(2026, 10, 20)
    expect(offsetLabel('Asia/Shanghai', now)).toBe('UTC+8')
    expect(offsetLabel('Asia/Kolkata', now)).toBe('UTC+5:30')
    expect(offsetLabel('America/Los_Angeles', now)).toBe('UTC-8')
    expect(offsetLabel('UTC', now)).toBe('UTC+0')
  })
})

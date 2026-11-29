import { describe, expect, it } from 'vitest'
import { niceTicks } from '../scale'

/** The axes of the live AIStack dashboard (recharts): zero and four equal steps, the top never below the data. */
describe('niceTicks', () => {
  it.each([
    // token axes
    [2_500_000, [0, 650_000, 1_300_000, 1_950_000, 2_600_000]],
    [139_000_000, [0, 35_000_000, 70_000_000, 105_000_000, 140_000_000]],
    [270_000_000, [0, 70_000_000, 140_000_000, 210_000_000, 280_000_000]],
    [1_150_000, [0, 300_000, 600_000, 900_000, 1_200_000]],
    // TTFT in ms, a percentage
    [3_500, [0, 900, 1800, 2700, 3600]],
    [100, [0, 25, 50, 75, 100]],
    // QPS, TPS, errors, the latency histogram
    [0.57, [0, 0.15, 0.3, 0.45, 0.6]],
    [76_000, [0, 20_000, 40_000, 60_000, 80_000]],
    [1.9, [0, 0.5, 1, 1.5, 2]],
    [190, [0, 50, 100, 150, 200]],
    // the examples of the old axes
    [116_100_000, [0, 30_000_000, 60_000_000, 90_000_000, 120_000_000]],
    [57.2, [0, 15, 30, 45, 60]],
    [68, [0, 20, 40, 60, 80]]
  ])('%s: %j', (top, ticks) => {
    const a = niceTicks(top)
    expect(a.ticks).toEqual(ticks)
    expect(a.max).toBe(ticks[4])
    expect(a.max).toBeGreaterThanOrEqual(top)
  })

  it('a value that is exactly a tick ends the axis there, not one step later', () => {
    expect(niceTicks(0.6).max).toBe(0.6)
    expect(niceTicks(80000).max).toBe(80000)
    expect(niceTicks(200).max).toBe(200)
  })

  it('nothing positive (0, negative, NaN, Infinity) is the axis 0..1', () => {
    for (const v of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      const a = niceTicks(v)
      expect(a.max).toBe(1)
      expect(a.ticks).toEqual([0, 0.25, 0.5, 0.75, 1])
    }
  })

  it('tiny and huge magnitudes: always zero and four steps, the top above the data, no floating-point tail', () => {
    for (let top = 1e-9; top < 1e16; top *= 1.7) {
      const a = niceTicks(top)
      expect(a.ticks).toHaveLength(5)
      expect(a.max).toBeGreaterThanOrEqual(top)
      // (a step of one digit is a whole unit, so up to 2x for a rough step just above one: recharts does the same)
      expect(a.max).toBeLessThan(top * 2.01)
      // two significant digits at most, the last one 0 or 5
      expect(Number(a.step.toPrecision(2))).toBe(a.step)
      for (const [i, tk] of a.ticks.entries()) expect(Math.abs(tk - i * a.step)).toBeLessThanOrEqual(a.step * 1e-9)
    }
    expect(niceTicks(0.0017).ticks).toEqual([0, 0.00045, 0.0009, 0.00135, 0.0018])
  })
})

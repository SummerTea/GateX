import { describe, expect, it } from 'vitest'
import { niceTicks } from '../scale'

/**
 * Expected values are the OUTPUT of the original: recharts-scale 0.4.5 `getNiceTickValues([0, max], 5, true)`
 * (AIStack's frontend/node_modules), run on each maximum. This is a port in plain numbers, not a copy.
 */
const ORIGINAL: Array<[number, number[]]> = [
  [0, [0, 1, 2, 3, 4]],
  [1e-9, [0, 2.5e-10, 5e-10, 7.5e-10, 1e-9]],
  [0.0017, [0, 0.00045, 0.0009, 0.00135, 0.0018]],
  [0.0123, [0, 0.0035, 0.007, 0.0105, 0.014]],
  [0.57, [0, 0.15, 0.3, 0.45, 0.6]],
  [0.6, [0, 0.15, 0.3, 0.45, 0.6]],
  [1, [0, 0.25, 0.5, 0.75, 1]],
  [1.9, [0, 0.5, 1, 1.5, 2]],
  [2, [0, 0.5, 1, 1.5, 2]],
  [3.3, [0, 0.85, 1.7, 2.55, 3.4]],
  [4, [0, 1, 2, 3, 4]],
  [5, [0, 2, 4, 6, 8]],
  [7.7, [0, 2, 4, 6, 8]],
  [9.99, [0, 3, 6, 9, 12]],
  [10, [0, 3, 6, 9, 12]],
  [12, [0, 3, 6, 9, 12]],
  [17, [0, 5, 10, 15, 20]],
  [33, [0, 9, 18, 27, 36]],
  [57.2, [0, 15, 30, 45, 60]],
  [68, [0, 20, 40, 60, 80]],
  [99, [0, 25, 50, 75, 100]],
  [100, [0, 25, 50, 75, 100]],
  [130, [0, 35, 70, 105, 140]],
  [180, [0, 45, 90, 135, 180]],
  [190, [0, 50, 100, 150, 200]],
  [200, [0, 50, 100, 150, 200]],
  [340, [0, 85, 170, 255, 340]],
  [999, [0, 250, 500, 750, 1000]],
  [1000, [0, 250, 500, 750, 1000]],
  [1010, [0, 300, 600, 900, 1200]],
  [3500, [0, 900, 1800, 2700, 3600]],
  [4000, [0, 1000, 2000, 3000, 4000]],
  [76000, [0, 20000, 40000, 60000, 80000]],
  [80000, [0, 20000, 40000, 60000, 80000]],
  [123456, [0, 35000, 70000, 105000, 140000]],
  [1150000, [0, 300000, 600000, 900000, 1200000]],
  [2500000, [0, 650000, 1300000, 1950000, 2600000]],
  [116100000, [0, 30000000, 60000000, 90000000, 120000000]],
  [139000000, [0, 35000000, 70000000, 105000000, 140000000]],
  [270000000, [0, 70000000, 140000000, 210000000, 280000000]],
  [4.2e15, [0, 1.5e15, 3e15, 4.5e15, 6e15]]
]

describe('niceTicks (recharts-scale getNiceTickValues([0, max], 5))', () => {
  it.each(ORIGINAL)('max %s gives what the original gives', (max, ticks) => {
    const a = niceTicks(max)
    expect(a.ticks).toEqual(ticks)
    expect(a.max).toBe(ticks[4])
    expect(a.step).toBe(ticks[1])
  })

  it('the live AIStack axes: latency 0/45/90/135/180, QPS, TPS, errors, tokens, TTFT', () => {
    expect(niceTicks(180).ticks).toEqual([0, 45, 90, 135, 180])
    expect(niceTicks(0.57).ticks).toEqual([0, 0.15, 0.3, 0.45, 0.6])
    expect(niceTicks(76000).ticks).toEqual([0, 20000, 40000, 60000, 80000])
    expect(niceTicks(1.9).ticks).toEqual([0, 0.5, 1, 1.5, 2])
    expect(niceTicks(2_500_000).ticks).toEqual([0, 650_000, 1_300_000, 1_950_000, 2_600_000])
    expect(niceTicks(139_000_000).ticks).toEqual([0, 35e6, 70e6, 105e6, 140e6])
    expect(niceTicks(1_150_000).ticks).toEqual([0, 300_000, 600_000, 900_000, 1_200_000])
    expect(niceTicks(999).ticks).toEqual([0, 250, 500, 750, 1000])
  })

  it('a maximum a hair above a tick (a float tail, a 13-digit integer) bumps the step: the top is never below the data', () => {
    // as the original (exact decimals) does: the ratio is just above a multiple of 0.05, so the next one
    expect(niceTicks(0.6000000000000001).ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8])
    expect(niceTicks(1_200_000_000_000_100).ticks).toEqual([0, 3.5e14, 7e14, 1.05e15, 1.4e15])
    for (const top of [0.6000000000000001, 1_200_000_000_000_100, 0.30000000000000004, 8_000_000_000_001]) expect(niceTicks(top).max).toBeGreaterThanOrEqual(top)
  })

  it('nothing positive (negative, NaN, Infinity) is the original\'s single-value axis 0..4', () => {
    for (const v of [-3, Number.NaN, Number.POSITIVE_INFINITY]) expect(niceTicks(v).ticks).toEqual([0, 1, 2, 3, 4])
  })

  it('always zero and four equal steps, the top never below the data, no floating-point tail, over every magnitude', () => {
    for (let top = 1e-9; top < 1e16; top *= 1.37) {
      const a = niceTicks(top)
      expect(a.ticks).toHaveLength(5)
      expect(a.max).toBeGreaterThanOrEqual(top)
      expect(Number(a.step.toPrecision(3))).toBe(a.step)
      for (const [i, tk] of a.ticks.entries()) expect(Math.abs(tk - i * a.step)).toBeLessThanOrEqual(a.step * 1e-9)
    }
  })
})

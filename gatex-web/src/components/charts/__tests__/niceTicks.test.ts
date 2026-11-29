import { describe, expect, it } from 'vitest'
import { niceTicks } from '../scale'

/** A step is 1, 2, 2.5 or 5 times a power of ten. */
const isNiceStep = (step: number): boolean => {
  const e = Math.floor(Math.log10(step))
  const m = step / 10 ** e
  return [1, 2, 2.5, 5, 10].some((x) => Math.abs(m - x) < 1e-9)
}

describe('niceTicks', () => {
  it.each([
    [0.57, [0, 0.2, 0.4, 0.6]],
    [76000, [0, 20000, 40000, 60000, 80000]],
    [58, [0, 20, 40, 60]],
    [190, [0, 50, 100, 150, 200]],
    [100, [0, 25, 50, 75, 100]],
    [5, [0, 1, 2, 3, 4, 5]],
    [116_100_000, [0, 25_000_000, 50_000_000, 75_000_000, 100_000_000, 125_000_000]],
    [57.2, [0, 20, 40, 60]],
    [68, [0, 25, 50, 75]]
  ])('%s: %j', (top, ticks) => {
    const a = niceTicks(top)
    expect(a.ticks).toEqual(ticks)
    expect(a.max).toBe(ticks[ticks.length - 1])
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

  it('tiny and huge magnitudes keep round ticks, free of floating-point noise', () => {
    for (const top of [1e-9, 3.3e-7, 0.0017, 0.9, 12345678901234, 4.2e15]) {
      const a = niceTicks(top)
      expect(a.max).toBeGreaterThanOrEqual(top)
      expect(isNiceStep(a.step)).toBe(true)
      expect(a.ticks[0]).toBe(0)
      expect(a.ticks.length).toBeGreaterThanOrEqual(4)
      expect(a.ticks.length).toBeLessThanOrEqual(6)
      // a whole multiple of the step, written without a floating-point tail (0.30000000000000004)
      for (const tk of a.ticks) expect(Number(tk.toPrecision(3))).toBe(tk)
    }
    expect(niceTicks(0.0017).ticks).toEqual([0, 0.0005, 0.001, 0.0015, 0.002])
  })

  it('the top never leaves a whole step of empty room above the data', () => {
    for (let top = 0.013; top < 1e7; top *= 1.37) {
      const a = niceTicks(top)
      expect(a.max).toBeGreaterThanOrEqual(top)
      expect(a.max - top).toBeLessThan(a.step)
      expect(isNiceStep(a.step)).toBe(true)
    }
  })

  it('a second axis asks for the first one\'s count of intervals and gets it where the steps allow', () => {
    // among steps that end on the same top, the one with the asked count of intervals wins
    expect(niceTicks(100, 4).ticks.length - 1).toBe(4)
    expect(niceTicks(100, 5).ticks.length - 1).toBe(5)
    // no step gives 4 intervals for 0.57 with the lowest top: it keeps the lowest top
    expect(niceTicks(0.57, 4).max).toBe(0.6)
  })
})

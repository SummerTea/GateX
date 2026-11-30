import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import zhCN from '@/i18n/zh-CN'
import { formatTokens, msTick } from '../dashboardMetrics'
import { formatPercentChange, pairChangeHint, percentChangeHint, periodOverPercentChange, rateChangeHint, type Translate } from '../dashboardCompare'

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhCN } })
const t = i18n.global.t as unknown as Translate
const same = '较昨日同期'
const fmt = (n: number) => String(n)

describe('axis labels as AIStack writes them', () => {
  it('latency ticks: ms below a second, seconds from it, trailing zeros dropped', () => {
    expect([0, 250, 500, 750, 1000].map(msTick)).toEqual(['0ms', '250ms', '500ms', '750ms', '1s'])
    expect([0, 900, 1800, 2700, 3600].map(msTick)).toEqual(['0ms', '900ms', '1.8s', '2.7s', '3.6s'])
  })

  it('token ticks: two decimals with K / M / B, a whole number below a thousand', () => {
    expect([0, 150, 200_000, 650_000, 1_300_000, 2_000_000_000].map(formatTokens)).toEqual(['0', '150', '200.00K', '650.00K', '1.30M', '2.00B'])
  })
})

describe('periodOverPercentChange', () => {
  it('(current - previous) / previous in percent', () => {
    expect(periodOverPercentChange(416, 35)).toBeCloseTo(1088.571, 2)
    expect(periodOverPercentChange(50, 100)).toBe(-50)
    expect(periodOverPercentChange(0, 100)).toBe(-100)
    expect(periodOverPercentChange(100, 100)).toBe(0)
  })

  it('no previous above 0, or a figure that is not a number: null, never Infinity or NaN', () => {
    expect(periodOverPercentChange(5, 0)).toBeNull()
    expect(periodOverPercentChange(5, -1)).toBeNull()
    expect(periodOverPercentChange(5, null)).toBeNull()
    expect(periodOverPercentChange(5, undefined)).toBeNull()
    expect(periodOverPercentChange(5, Number.NaN)).toBeNull()
    expect(periodOverPercentChange(Number.NaN, 5)).toBeNull()
    expect(periodOverPercentChange(null, 5)).toBeNull()
    expect(periodOverPercentChange(0, 0)).toBeNull()
  })
})

describe('formatPercentChange', () => {
  it('a sign on a rise, one decimal, a dash for none', () => {
    expect(formatPercentChange(1088.571)).toBe('+1088.6%')
    expect(formatPercentChange(-24.84)).toBe('-24.8%')
    expect(formatPercentChange(0.4)).toBe('+0.4%')
    expect(formatPercentChange(null)).toBe('-')
  })

  it('a change that rounds to zero has no sign, either way', () => {
    expect(formatPercentChange(0)).toBe('0.0%')
    expect(formatPercentChange(0.04)).toBe('0.0%')
    expect(formatPercentChange(-0.04)).toBe('0.0%')
    expect(formatPercentChange(0.05)).toBe('+0.1%')
  })
})

describe('the hints', () => {
  it('one figure: the previous value and the change; with no previous traffic only the change, which is a dash', () => {
    expect(percentChangeHint(416, 35, same, fmt, t)).toBe('较昨日同期 35 · 环比 +1088.6%')
    expect(percentChangeHint(10, 20, '上期', fmt, t)).toBe('上期 20 · 环比 -50.0%')
    expect(percentChangeHint(10, 0, same, fmt, t)).toBe('环比 -')
    expect(percentChangeHint(0, 0, same, fmt, t)).toBe('环比 -')
  })

  it('two figures: both previous values and each change', () => {
    expect(pairChangeHint([521, 205], [62, 52], same, fmt, t)).toBe('较昨日同期 62 / 52 · 环比 +740.3% / +294.2%')
    expect(pairChangeHint([1, 2], [0, 4], '上期', fmt, t)).toBe('上期 0 / 4 · 环比 - / -50.0%')
    expect(pairChangeHint([1, 2], [0, 0], '上期', fmt, t)).toBe('环比 - / -')
    expect(pairChangeHint([Number.NaN, 2], [3, 4], '上期', [(n) => `${n}ms`, (n) => `${n}s`], t)).toBe('上期 3ms / 4s · 环比 - / -50.0%')
  })

  it('a rate: the previous rate and the change; 0 with traffic is a real value; no traffic is only the change', () => {
    expect(rateChangeHint(99.2, 98.7, 35, same, t)).toBe('较昨日同期 98.7% · 环比 +0.5%')
    // the previous rate is written as the card writes it: 100% only when exact, never 100.0%
    expect(rateChangeHint(50, 99.96, 12, '上期', t)).toMatch(/^上期 99\.9% · /)
    expect(rateChangeHint(50, 100, 12, '上期', t)).toMatch(/^上期 100% · /)
    expect(rateChangeHint(50, 0, 12, '上期', t)).toBe('上期 0% · 环比 -')
    expect(rateChangeHint(50, 0, 0, '上期', t)).toBe('环比 -')
    expect(rateChangeHint(50, null, 0, '上期', t)).toBe('环比 -')
    expect(rateChangeHint(50, undefined, 3, '上期', t)).toBe('上期 0% · 环比 -')
    expect(rateChangeHint(0, 40, 3, '上期', t)).toBe('上期 40.0% · 环比 -100.0%')
  })
})

import { describe, expect, it } from 'vitest'
import { pageBalanceStats } from '../userStats'

describe('pageBalanceStats (the users page stat cards)', () => {
  it('an empty page is all zeros', () => {
    expect(pageBalanceStats([])).toEqual({ balance: 0, funded: 0, debt: 0 })
  })

  it('sums the balances and counts positive and negative ones; a zero balance counts as neither', () => {
    const s = pageBalanceStats([{ balance: 10.5 }, { balance: 0 }, { balance: -3.25 }, { balance: 4 }])
    expect(s.balance).toBeCloseTo(11.25, 10)
    expect(s.funded).toBe(2)
    expect(s.debt).toBe(1)
  })

  it('negative balances reduce the sum and can make it negative', () => {
    expect(pageBalanceStats([{ balance: -5 }, { balance: -2 }, { balance: 1 }])).toEqual({ balance: -6, funded: 1, debt: 2 })
  })

  it('the sign is that of the four-decimal figure shown: dust counts as neither', () => {
    const s = pageBalanceStats([{ balance: 0.00003 }, { balance: -0.00002 }, { balance: 0.00005 }, { balance: -0.00005 }])
    expect(s.funded).toBe(1)
    expect(s.debt).toBe(1)
  })

  it('a row without a numeric balance is skipped', () => {
    expect(pageBalanceStats([{}, { balance: undefined }, { balance: '3' }, { balance: Number.NaN }, { balance: 2 }])).toEqual({ balance: 2, funded: 1, debt: 0 })
  })
})

/** The figures over one page of the user list (AIStack /admin/users stat cards: 当前页余额 / 有余额 / 欠费). */
export interface PageBalanceStats {
  /** Sum of the balances on the page (negative balances subtract). */
  balance: number
  /** Persons with a balance above zero. */
  funded: number
  /** Persons with a balance below zero. */
  debt: number
}

export function pageBalanceStats(rows: ReadonlyArray<{ balance?: unknown }>): PageBalanceStats {
  const stats: PageBalanceStats = { balance: 0, funded: 0, debt: 0 }
  for (const row of rows) {
    const b = row.balance
    if (typeof b !== 'number' || !Number.isFinite(b)) continue
    stats.balance += b
    // the sign of what the cell shows (four decimals): 0.00003 reads $0.0000 and is neither funded nor in debt
    // (rounded on the magnitude, as the figure is, so -0.00005 reads -$0.0001)
    const shown = Math.round(Math.abs(b) * 1e4)
    if (shown > 0) {
      if (b > 0) stats.funded++
      else stats.debt++
    }
  }
  return stats
}

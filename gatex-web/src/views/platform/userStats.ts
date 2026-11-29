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
    if (b > 0) stats.funded++
    else if (b < 0) stats.debt++
  }
  return stats
}

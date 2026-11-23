import { settleMember, type SettleResult } from '@/api/admin'
import type { HeldBalance } from '@/api/types'
import { formatMoney } from '@/components/house'
import type { NativeResolver } from '@/composables/nativeUsers'
import { i18n } from '@/i18n'

/** `已回收 $1.2500，转入你的余额` / `已发放 $0.5000 补平欠额` / `余额已为零`. */
export function settleText(r: SettleResult): string {
  const key = r.direction === 'reclaimed' || r.direction === 'covered' ? r.direction : 'none'
  return i18n.global.t(`house.outcome.settled.${key}`, { amount: formatMoney(Math.abs(r.amount), 4) })
}

/**
 * Zero the upstream row of a removed member (platform administrator; POST /gatex/admin/members/:id/settle):
 * a positive balance goes to the administrator's own row, a negative one is written off by a mint.
 */
export async function settleHeld(row: Pick<HeldBalance, 'member_id'>): Promise<string> {
  return settleText(await settleMember(row.member_id))
}

/** Who the held rows are, by member id (`e-mail`), through the native-user resolver; unknown rows are left out. */
export async function heldLabels(resolver: NativeResolver, rows: HeldBalance[]): Promise<Record<number, string>> {
  const people = await resolver.resolve(rows.map((r) => r.native_user_id))
  const out: Record<number, string> = {}
  for (const r of rows) {
    const p = people.get(r.native_user_id)
    if (p) out[r.member_id] = p.person.email
  }
  return out
}

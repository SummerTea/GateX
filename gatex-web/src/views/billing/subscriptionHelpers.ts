import type { AdminGroup, AdminSubscription } from '@/api/subscriptions'
import { formatMoney } from '@/components/house'

const DAY = 86400000

/** `$20.00` for a limit, the word for no limit. */
export const limitText = (limit: number | null | undefined, unlimited: string): string => (typeof limit === 'number' && limit > 0 ? formatMoney(limit, 2) : unlimited)

/** The limits of a group as one line: `日 $20.00 · 周 $100.00 · 月 不限`. */
export function groupLimitsParts(g: Pick<AdminGroup, 'daily_limit_usd' | 'weekly_limit_usd' | 'monthly_limit_usd'>, unlimited: string): { daily: string; weekly: string; monthly: string } {
  return { daily: limitText(g.daily_limit_usd, unlimited), weekly: limitText(g.weekly_limit_usd, unlimited), monthly: limitText(g.monthly_limit_usd, unlimited) }
}

/** A subscription's expiry has passed (whatever the stored status says). */
export const isLapsed = (s: Pick<AdminSubscription, 'expires_at'>, now = Date.now()): boolean => Date.parse(s.expires_at) <= now

/** The status to show: an `active` one whose time is up reads as expired. */
export function shownStatus(s: Pick<AdminSubscription, 'status' | 'expires_at' | 'revoked_at'>, now = Date.now()): 'active' | 'expired' | 'suspended' | 'revoked' {
  if (s.revoked_at || s.status === 'revoked') return 'revoked'
  if (s.status === 'suspended') return 'suspended'
  if (s.status === 'expired' || isLapsed(s, now)) return 'expired'
  return 'active'
}

/** What the server will make of an adjustment: an expired subscription counts from now, a running one from its expiry. */
export function adjustedExpiry(expiresAt: string, days: number, now = Date.now()): Date {
  const from = Date.parse(expiresAt) <= now ? now : Date.parse(expiresAt)
  return new Date(from + days * DAY)
}

/**
 * What an assignment did, told by comparing the answer with the subscription the member had BEFORE the call
 * (both are the server's own rows, so no clock is involved): none before = created; the same row with a newer
 * `updated_at` = renewed (an expired one starts a fresh term); the same row as it was = unchanged.
 */
export function assignOutcome(before: Pick<AdminSubscription, 'id' | 'updated_at'> | null, after: Pick<AdminSubscription, 'id' | 'updated_at'>): 'created' | 'renewed' | 'unchanged' {
  if (!before || before.id !== after.id) return 'created'
  return before.updated_at === after.updated_at ? 'unchanged' : 'renewed'
}

/** An id for one submission, kept for a retry of the same one. */
export const newKey = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`)

/**
 * 账单 & 充值 API: the balance overview, the own and the platform-wide ledger, the leftovers list
 * (backend/internal/gatex/httpapi/handlers_balances.go, handlers_keys.go ownTransfers) and the member's own
 * upstream account and subscriptions (upstream `GET /auth/me`, `GET /subscriptions/summary`).
 */
import { http } from './http'
import type { PaginatedResponse, TransferKind, TransferRow } from './types'

const T = '/gatex/team'
const A = '/gatex/admin'

/* ---- balance overview (GET /team/teams/:id/balances) ---- */

export interface BalanceTeam {
  id: number
  code: string
  name: string
  path: string
  depth: number
  status: string
}

/** One team; the figures are about the members of the team itself, not of its subtree. */
export interface TeamBalance {
  team: BalanceTeam
  member_count: number
  balance_total: number
  frozen_total: number
  negative_count: number
  /** Removed members that still hold a balance or a frozen balance; they are in none of the totals. */
  removed_with_balance: number
}

/** The sum of the requested scope, every page of it. */
export interface BalanceTotals {
  balance: number
  frozen: number
  members: number
  negative: number
  removed_with_balance: number
}

export interface BalanceOverview extends PaginatedResponse<TeamBalance> {
  totals: BalanceTotals
}

export async function teamBalances(id: number, p: { subtree?: boolean; page?: number; page_size?: number }, signal?: AbortSignal): Promise<BalanceOverview> {
  const params = { page: p.page, page_size: p.page_size, ...(p.subtree ? { subtree: 1 } : {}) }
  return (await http.get<BalanceOverview>(`${T}/teams/${id}/balances`, { params, signal })).data
}

/* ---- ledgers ---- */

export interface LedgerParams {
  page?: number
  page_size?: number
  kind?: TransferKind | ''
  /** `YYYY-MM-DD`, inclusive (a date-only `end` covers the whole day). */
  start?: string
  end?: string
}

const ledgerQuery = (p: LedgerParams & { team_id?: number | null }) => ({
  page: p.page,
  page_size: p.page_size,
  ...(p.kind ? { kind: p.kind } : {}),
  ...(p.start ? { start: p.start } : {}),
  ...(p.end ? { end: p.end } : {}),
  ...(p.team_id ? { team_id: p.team_id } : {})
})

/** A row of the caller's own ledger: `in` = the caller received it, `out` = the caller gave it away (or had it reclaimed). */
export interface OwnTransfer extends TransferRow {
  direction: 'in' | 'out'
  /**
   * Who a masked side is, when the server can say: the name and role (`team_admin`, `platform_admin`) of a team
   * administrator of the caller's team or one above it, or of a platform administrator. `null` otherwise.
   * (Typed from the backend DTO, not yet checked against a real response.)
   */
  actor_name?: string | null
  actor_role?: string | null
  from_name?: string | null
  from_role?: string | null
  to_name?: string | null
  to_role?: string | null
}

export async function ownTransfers(p: LedgerParams, signal?: AbortSignal): Promise<PaginatedResponse<OwnTransfer>> {
  return (await http.get<PaginatedResponse<OwnTransfer>>(`${T}/me/transfers`, { params: ledgerQuery(p), signal })).data
}

/** The ledger of the whole platform (platform administrator only); nothing is masked. */
export async function adminTransfers(p: LedgerParams & { team_id?: number | null }, signal?: AbortSignal): Promise<PaginatedResponse<TransferRow>> {
  return (await http.get<PaginatedResponse<TransferRow>>(`${A}/transfers`, { params: ledgerQuery(p), signal })).data
}

/* ---- leftovers (GET /admin/leftovers) ---- */

export interface Leftover {
  member_id: number
  native_user_id: number
  person: { id: number; email: string; display_name: string; deleted: boolean }
  team: { id: number; code: string; name: string; deleted: boolean }
  member_status: string
  /** The member row is claimed for a purge that did not finish. */
  claimed: boolean
  balance: number
  frozen: number
}

export async function listLeftovers(p: { page?: number; page_size?: number }, signal?: AbortSignal): Promise<PaginatedResponse<Leftover>> {
  return (await http.get<PaginatedResponse<Leftover>>(`${A}/leftovers`, { params: p, signal })).data
}

/* ---- the member's own upstream account ---- */

/** A figure the server did not send is `null` (shown as "-"), never a made-up zero. */
export interface OwnAccount {
  balance: number | null
  frozen: number | null
}

/** Upstream `GET /auth/me`: the balance and the hold that has not settled (`frozen_balance`). */
export async function ownAccount(signal?: AbortSignal): Promise<OwnAccount> {
  const { data } = await http.get<{ balance?: number; frozen_balance?: number }>('/auth/me', { signal })
  return { balance: typeof data.balance === 'number' ? data.balance : null, frozen: typeof data.frozen_balance === 'number' ? data.frozen_balance : null }
}

/* ---- the member's own subscriptions (read only) ---- */

/** Upstream handler.SubscriptionSummaryItem (limits are omitted when the group sets none). */
export interface SubscriptionItem {
  id: number
  group_id: number
  group_name: string
  status: string
  daily_used_usd?: number
  daily_limit_usd?: number
  weekly_used_usd?: number
  weekly_limit_usd?: number
  monthly_used_usd?: number
  monthly_limit_usd?: number
  expires_at?: string
}

export interface SubscriptionSummary {
  active_count: number
  total_used_usd: number
  subscriptions: SubscriptionItem[]
}

/** Upstream `GET /subscriptions/summary`: the active subscriptions of the signed-in user. */
export async function subscriptionSummary(signal?: AbortSignal): Promise<SubscriptionSummary> {
  return (await http.get<SubscriptionSummary>('/subscriptions/summary', { signal })).data
}

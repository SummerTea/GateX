import type { ProviderAccount } from '@/api/accounts'

/**
 * What an account is doing right now, one state. The console's AccountStatusIndicator shows a rate limit or an
 * overload INSTEAD of the status badge; here an error comes first (it needs the administrator, the others heal).
 */
export type RuntimeKind = 'error' | 'rate_limited' | 'overloaded' | 'temp_unschedulable' | 'inactive' | 'quota_exceeded' | 'paused' | 'active'

export interface Runtime {
  kind: RuntimeKind
  /** When the state ends (rate limit, overload, temporary pause), ISO. */
  until: string | null
}

const later = (iso: string | null | undefined, now: number): iso is string => !!iso && Date.parse(iso) > now

const exceeded = (used?: number | null, limit?: number | null): boolean => typeof limit === 'number' && limit > 0 && typeof used === 'number' && used >= limit

export function runtimeOf(a: ProviderAccount, now = Date.now()): Runtime {
  if (a.status === 'error') return { kind: 'error', until: null }
  if (later(a.rate_limit_reset_at, now)) return { kind: 'rate_limited', until: a.rate_limit_reset_at }
  if (later(a.overload_until, now)) return { kind: 'overloaded', until: a.overload_until }
  if (later(a.temp_unschedulable_until, now)) return { kind: 'temp_unschedulable', until: a.temp_unschedulable_until }
  if (a.status !== 'active') return { kind: 'inactive', until: null }
  if (exceeded(a.quota_used, a.quota_limit) || exceeded(a.quota_daily_used, a.quota_daily_limit) || exceeded(a.quota_weekly_used, a.quota_weekly_limit)) return { kind: 'quota_exceeded', until: null }
  if (!a.schedulable) return { kind: 'paused', until: null }
  return { kind: 'active', until: null }
}

/** The GxStatusBadge colour of a state. */
export const badgeOf = (k: RuntimeKind): string => (k === 'active' ? 'active' : k === 'error' || k === 'overloaded' ? 'error' : k === 'inactive' || k === 'paused' ? 'inactive' : 'warning')

/** Model rate limits that are still running (extra.model_rate_limits), by model. */
export function modelLimits(a: ProviderAccount, now = Date.now()): Array<{ model: string; until: string }> {
  const limits = a.extra?.model_rate_limits
  if (typeof limits !== 'object' || limits === null) return []
  return Object.entries(limits as Record<string, { rate_limit_reset_at?: string }>)
    .filter(([, v]) => later(v?.rate_limit_reset_at, now))
    .map(([model, v]) => ({ model, until: v.rate_limit_reset_at as string }))
}

/** Whether "清除错误" has anything to clear: an error, a rate limit, an overload, a temporary pause or a model limit. */
export function hasClearable(a: ProviderAccount, now = Date.now()): boolean {
  return a.status === 'error' || later(a.rate_limit_reset_at, now) || later(a.overload_until, now) || later(a.temp_unschedulable_until, now) || modelLimits(a, now).length > 0
}

/**
 * Switched off by an administrator. Upstream's account status for it is `inactive`; `disabled` is accepted too
 * (the GateX contract names it so).
 */
export const isDisabled = (a: ProviderAccount): boolean => (a.status as string) === 'inactive' || (a.status as string) === 'disabled'

/** provider.needs_recovery as the server derives it: something to clear, on an account that is not disabled. A pause is not one. */
export const needsRecovery = (a: ProviderAccount, now = Date.now()): boolean => !isDisabled(a) && hasClearable(a, now)

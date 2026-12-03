import type { LatencyStats, LiveCounts, LiveDashboard, LiveLatency, LiveModel, LivePhase } from '@/api/dashboardAdmin'
import { DASH, msText } from './dashboardMetrics'

/**
 * 实时在途: the helpers of the live block (LiveInflight.vue). The figures are the server's (GET
 * /gatex/admin/dashboard/live); here they are only turned into text and tones.
 */

/** How often the live block asks (the instances publish every 2s). */
export const LIVE_POLL_MS = 5000

const pad = (n: number): string => String(n).padStart(2, '0')

/** An age: `850ms`, `12.3s`, `4m05s`, `1h02m`. */
export function ageText(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return DASH
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const s = Math.floor(ms / 1000)
  if (s < 3600) return `${Math.floor(s / 60)}m${pad(s % 60)}s`
  return `${Math.floor(s / 3600)}h${pad(Math.floor((s % 3600) / 60))}m`
}

export type LiveTone = 'ok' | 'warn' | 'bad'

/**
 * The state of a set of in-flight requests: `bad` when any has been without output for the stall time (queued or
 * waiting that long, or stalled after output), `warn` when any has run for more than a minute, else `ok`.
 */
export function liveTone(c: LiveCounts | null | undefined): LiveTone {
  if (!c) return 'ok'
  if (c.silent > 0 || c.stalled > 0) return 'bad'
  if (c.over_1m > 0) return 'warn'
  return 'ok'
}

/** What the block says first: `idle` with nothing in flight, else the tone of the requests. */
export type LiveHealth = 'idle' | LiveTone

export function liveHealth(c: LiveCounts | null | undefined): LiveHealth {
  return !c || c.in_flight <= 0 ? 'idle' : liveTone(c)
}

/** The phases a request in flight is in, in the order it passes through them (停滞 before 收尾: it is the one to see). */
export const LIVE_PHASES = ['queued', 'waiting', 'streaming', 'stalled', 'finishing'] as const satisfies readonly LivePhase[]

/** The in-flight requests by phase: the segments of the bar and the figures under it. */
export function livePhases(c: LiveCounts): Array<{ key: LivePhase; value: number }> {
  return LIVE_PHASES.map((key) => ({ key, value: Math.max(0, c[key] || 0) }))
}

export const TONE_TEXT: Record<LiveTone, string> = { ok: 'text-fg', warn: 'text-warning-700', bad: 'text-danger-500' }

/** A count that is a problem when above zero: its tone. */
export const countTone = (n: number, bad = true): string => (n > 0 ? (bad ? TONE_TEXT.bad : TONE_TEXT.warn) : TONE_TEXT.ok)

/** `P50 / P99` of one metric. */
export function pairText(s: LatencyStats | null | undefined): string {
  if (!s || s.sample_count === 0) return DASH
  return `${msText(s.p50_ms)} / ${msText(s.p99_ms)}`
}

/**
 * How much the in-flight requests lift a metric's P99: the factor (≥ 1) when both are known, else null. A backlog
 * shows here first: the finished requests may still look fine while the waiting ones already took minutes.
 */
export function p99Lift(completed: LatencyStats | null | undefined, all: LatencyStats | null | undefined): number | null {
  const a = completed?.p99_ms
  const b = all?.p99_ms
  if (typeof a !== 'number' || typeof b !== 'number' || a <= 0) return null
  return b / a
}

/** The rows of the latency comparison. */
export function latencyCompare(l: LiveLatency | null | undefined): Array<{ key: 'ttft' | 'tpot' | 'duration'; completed: LatencyStats; all: LatencyStats; lift: number | null }> {
  if (!l) return []
  return (['ttft', 'tpot', 'duration'] as const).map((key) => ({ key, completed: l.completed[key], all: l.with_in_flight[key], lift: p99Lift(l.completed[key], l.with_in_flight[key]) }))
}

/** The in-flight requests of one model on one account (0: not yet assigned); null when it has none. */
export function accountLive(d: LiveDashboard | null | undefined, model: string, accountId: number): LiveCounts | null {
  const m = d?.models.find((x) => x.model === model)
  return m?.accounts.find((a) => a.account_id === accountId)?.counts ?? null
}

/**
 * The accounts of a model with requests in flight that are not among `known` (the south table's rows): an account
 * whose every request hangs has no finished row in the window. The requests not yet given an account are the live
 * block's (排队), not an account's.
 */
export function liveOnlyAccounts(d: LiveDashboard | null | undefined, model: string, known: number[]): LiveModel['accounts'] {
  const m = d?.models.find((x) => x.model === model)
  if (!m) return []
  const seen = new Set(known)
  return m.accounts.filter((a) => a.account_id > 0 && !seen.has(a.account_id))
}

/** `x / y` with the share, or a dash: how many of `of` a figure covers. */
export function coverageText(n: number | undefined, of: number | undefined): string {
  if (typeof n !== 'number' || typeof of !== 'number' || of <= 0) return DASH
  return `${n}/${of} (${Math.round((n / of) * 100)}%)`
}

import type { UsageRecord } from '@/api/usageRecords'

/**
 * 耗时 column of the call list: the first token, the total time and the output rate, as upstream's usage table reads
 * them (frontend/src/utils/latencyHealth.ts: same thresholds and formula, written again here).
 *
 * First token: under 10s is fine, 10-30s slowish, 30-60s slow, 60s and over critical. Total time: a stream is long by
 * nature, so the thresholds are 1min / 3min / 5min.
 */
export type LatencySeverity = 'good' | 'warn' | 'slow' | 'critical'

interface Thresholds {
  warn: number
  slow: number
  critical: number
}

export const FIRST_TOKEN_THRESHOLDS_MS: Thresholds = { warn: 10_000, slow: 30_000, critical: 60_000 }
export const DURATION_THRESHOLDS_MS: Thresholds = { warn: 60_000, slow: 180_000, critical: 300_000 }

const classify = (ms: number, th: Thresholds): LatencySeverity => (ms >= th.critical ? 'critical' : ms >= th.slow ? 'slow' : ms >= th.warn ? 'warn' : 'good')
export const firstTokenSeverity = (ms: number): LatencySeverity => classify(ms, FIRST_TOKEN_THRESHOLDS_MS)
export const durationSeverity = (ms: number): LatencySeverity => classify(ms, DURATION_THRESHOLDS_MS)

/* The palette has three hues: the two middle tiers are two shades of the warning one. Whole class names, for the scanner. */
export const LATENCY_TEXT: Record<LatencySeverity, string> = {
  good: 'text-success-600',
  warn: 'text-warning-600',
  slow: 'text-warning-700',
  critical: 'text-danger-500'
}
/** The bar of a call without a first token: the total time's tier alone. */
export const LATENCY_BAR: Record<LatencySeverity, string> = {
  good: 'bg-success-500',
  warn: 'bg-warning-400',
  slow: 'bg-warning-600',
  critical: 'bg-danger-500'
}
/** The upper end of the gradient bar (the first token's tier) and its lower end (the total time's). */
export const LATENCY_BAR_FROM: Record<LatencySeverity, string> = {
  good: 'from-success-500',
  warn: 'from-warning-400',
  slow: 'from-warning-600',
  critical: 'from-danger-500'
}
export const LATENCY_BAR_TO: Record<LatencySeverity, string> = {
  good: 'to-success-500',
  warn: 'to-warning-400',
  slow: 'to-warning-600',
  critical: 'to-danger-500'
}

/** Request types upstream counts a rate for. */
const RATE_TYPES = ['sync', 'stream', 'ws_v2', 'cyber']

/**
 * Output tokens per second over the whole duration (the first-token wait included; the output may include reasoning
 * tokens): output_tokens × 1000 ÷ duration_ms. Null for an image call, another request type, no output, or no duration.
 */
export function outputRate(r: Pick<UsageRecord, 'output_tokens' | 'duration_ms' | 'image_count' | 'image_output_tokens' | 'billing_mode' | 'request_type'>): number | null {
  const out = r.output_tokens
  const ms = r.duration_ms
  if ((r.image_count ?? 0) > 0 || (r.image_output_tokens ?? 0) > 0 || r.billing_mode === 'image') return null
  if (r.request_type && !RATE_TYPES.includes(r.request_type)) return null
  if (!Number.isFinite(out) || out <= 0 || ms == null || !Number.isFinite(ms) || ms <= 0) return null
  return (out * 1000) / ms
}

/** `45.2 tok/s`, or — when there is no rate. */
export function outputRateLabel(r: Parameters<typeof outputRate>[0]): string {
  const v = outputRate(r)
  return v === null ? '—' : `${v.toFixed(1)} tok/s`
}

/** The CSV figure: the rate with one decimal and no unit, empty when there is none. */
export function outputRateCsv(r: Parameters<typeof outputRate>[0]): string {
  const v = outputRate(r)
  return v === null ? '' : v.toFixed(1)
}

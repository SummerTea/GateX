import type { BarBucket, ErrorsInfo, PercentileKey, ProviderStat } from '@/api/dashboardAdmin'
import { DASH, msText, rateText } from './dashboardMetrics'

/** The longest window the south-bound reads answer (the server refuses more with a 400). */
export const SOUTH_MAX_DAYS = 31
export const southTooLong = (r: { start: Date; end: Date }): boolean => r.end.getTime() - r.start.getTime() > SOUTH_MAX_DAYS * 86_400_000

export const PERCENTILES: PercentileKey[] = ['p50', 'p75', 'p90', 'p95', 'p99']
export const percentileLabel = (k: PercentileKey): string => k.toUpperCase()

/** The first token of a bucket: up to a second is normal, up to three seconds slow, beyond that bad. */
export const TTFT_SLOW_MS = 1000
export const TTFT_BAD_MS = 3000
/** A bucket where this share of the attempts failed is a fault, whatever its first-token time. */
export const FAULT_SHARE = 0.2

export type BarTone = 'none' | 'ok' | 'slow' | 'bad' | 'fault'

/** The colour of a bucket of the time bar: grey without requests, dark red at 20 % errors or more, else by the first token. */
export function barTone(b: BarBucket): BarTone {
  const errors = b.errors ?? 0
  if (b.requests <= 0 && errors <= 0) return 'none'
  if (errors > 0 && errors / (b.requests + errors) >= FAULT_SHARE) return 'fault'
  if (b.requests <= 0 || b.ttft_ms === null || b.ttft_ms <= 0) return 'none'
  if (b.ttft_ms <= TTFT_SLOW_MS) return 'ok'
  if (b.ttft_ms <= TTFT_BAD_MS) return 'slow'
  return 'bad'
}

/** The colours of the tones (the bar and its legend). */
export const TONE_CLASS: Record<BarTone, string> = {
  none: 'bg-border',
  ok: 'bg-success-500',
  slow: 'bg-warning-500',
  bad: 'bg-danger-400',
  fault: 'bg-danger-800'
}

/** `98.5%`;`—` for a share the server left null. */
export function pctText(v: number | null | undefined, digits = 1): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${(v * 100).toFixed(digits)}%` : DASH
}

/** The share of the model's tokens as a width, 0..100. */
export const barWidth = (share: number): number => Math.max(0, Math.min(100, share * 100))

/** The latency metrics of a row at the chosen percentile. */
export const pick = (d: { p50: number | null; p75: number | null; p90: number | null; p95: number | null; p99: number | null }, k: PercentileKey): number | null => d[k]

export const ttftText = (p: ProviderStat, k: PercentileKey): string => msText(pick(p.ttft, k))
export const tpotText = (p: ProviderStat, k: PercentileKey): string => msText(pick(p.tpot, k))
export const durationText = (p: ProviderStat, k: PercentileKey): string => msText(pick(p.duration, k))
export const outputRateText = (p: ProviderStat, k: PercentileKey): string => rateText(pick(p.output_rate, k))

/** Why the success rates are missing, as an i18n key (the reason the server gave), or '' while they are there. */
export const errorsReasonKey = (e: ErrorsInfo | null | undefined): string => (!e || e.available ? '' : e.reason === 'before_retention' ? 'dash.south.reasonRetention' : 'dash.south.reasonOps')

/** The model of the window with the most tokens (first of the split: it comes most tokens first, but the order is not relied on). */
export function topModel(rows: Array<{ model: string; total_tokens: number }> | null | undefined): string {
  let best = ''
  let tokens = -1
  for (const r of rows ?? []) {
    if (r.total_tokens > tokens) {
      best = r.model
      tokens = r.total_tokens
    }
  }
  return best
}

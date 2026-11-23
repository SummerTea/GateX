import type { OpsMetricThresholds, OpsOverview } from '@/api/ops'

/** The rules of upstream's health card (OpsDashboardHeader.vue): pure functions of the overview, no request. */

export interface DiagnosisItem {
  type: 'critical' | 'warning' | 'info'
  /** i18n keys under `ops.diagnosis` and the values they take. */
  message: string
  impact: string
  action?: string
  values?: Record<string, string | number>
}

/** Nothing is being served and nothing failed: the score then means nothing. */
export function isIdle(o: OpsOverview | null | undefined): boolean {
  if (!o) return true
  return (o.qps?.current ?? 0) === 0 && (o.error_rate ?? 0) === 0
}

const item = (type: DiagnosisItem['type'], key: string, values?: DiagnosisItem['values'], action = true): DiagnosisItem => ({ type, message: key, impact: `${key}Impact`, action: action ? `${key}Action` : undefined, values })

export function diagnose(o: OpsOverview | null | undefined): DiagnosisItem[] {
  if (!o) return []
  if (isIdle(o)) return [item('info', 'idle', undefined, false)]
  const out: DiagnosisItem[] = []

  // Resources first.
  const sm = o.system_metrics
  if (sm) {
    if (sm.db_ok === false) out.push(item('critical', 'dbDown'))
    if (sm.redis_ok === false) out.push(item('warning', 'redisDown'))
    const cpu = sm.cpu_usage_percent ?? 0
    if (cpu > 90) out.push(item('critical', 'cpuCritical', { usage: cpu.toFixed(1) }))
    else if (cpu > 80) out.push(item('warning', 'cpuHigh', { usage: cpu.toFixed(1) }))
    const mem = sm.memory_usage_percent ?? 0
    if (mem > 90) out.push(item('critical', 'memoryCritical', { usage: mem.toFixed(1) }))
    else if (mem > 85) out.push(item('warning', 'memoryHigh', { usage: mem.toFixed(1) }))
  }

  const ttft = o.ttft?.p99_ms ?? 0
  if (ttft > 500) out.push(item('warning', 'ttftHigh', { ttft: ttft.toFixed(0) }))

  const upstream = (o.upstream_error_rate ?? 0) * 100
  if (upstream > 5) out.push(item('critical', 'upstreamCritical', { rate: upstream.toFixed(2) }))
  else if (upstream > 2) out.push(item('warning', 'upstreamHigh', { rate: upstream.toFixed(2) }))

  const errors = (o.error_rate ?? 0) * 100
  if (errors > 3) out.push(item('critical', 'errorHigh', { rate: errors.toFixed(2) }))
  else if (errors > 0.5) out.push(item('warning', 'errorElevated', { rate: errors.toFixed(2) }))

  const sla = (o.sla ?? 0) * 100
  if (sla < 90) out.push(item('critical', 'slaCritical', { sla: sla.toFixed(2) }))
  else if (sla < 98) out.push(item('warning', 'slaLow', { sla: sla.toFixed(2) }))

  // The score itself last.
  const score = o.health_score
  if (typeof score === 'number' && Number.isFinite(score)) {
    if (score < 60) out.push(item('critical', 'healthCritical', { score }))
    else if (score < 90) out.push(item('warning', 'healthLow', { score }))
  }

  if (out.length === 0) out.push(item('info', 'healthy', undefined, false))
  return out
}

export type ThresholdLevel = 'normal' | 'warning' | 'critical'

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** SLA is higher-is-better: under the minimum is critical, within 0.1 point above it a warning. A missing threshold is "normal". */
export function slaLevel(slaPercent: number | null, t: OpsMetricThresholds | null): ThresholdLevel {
  const min = t?.sla_percent_min
  if (!finite(slaPercent) || !finite(min)) return 'normal'
  if (slaPercent < min) return 'critical'
  if (slaPercent < min + 0.1) return 'warning'
  return 'normal'
}

/** The others are lower-is-better: at the maximum is critical, from 80 % of it a warning. */
export function maxLevel(value: number | null | undefined, max: number | null | undefined): ThresholdLevel {
  if (!finite(value) || !finite(max)) return 'normal'
  if (value >= max) return 'critical'
  if (value >= max * 0.8) return 'warning'
  return 'normal'
}

/** Resource gauges (CPU, memory, database and Redis pools). */
export function usageLevel(percent: number | null, warn: number, critical: number): ThresholdLevel {
  if (!finite(percent)) return 'normal'
  if (percent >= critical) return 'critical'
  if (percent >= warn) return 'warning'
  return 'normal'
}

export const GOROUTINES_WARN = 8000
export const GOROUTINES_CRITICAL = 15000

/** A job whose last error is newer than its last success. */
export function jobFailing(hb: { last_success_at?: string | null; last_error_at?: string | null } | null | undefined): boolean {
  return !!hb?.last_error_at && (!hb.last_success_at || hb.last_error_at > hb.last_success_at)
}

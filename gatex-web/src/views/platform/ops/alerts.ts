import type { OpsAlertEvent } from '@/api/ops'

/** P0 is the most severe; an older rule may still carry critical / warning / info (the same ladder). */
const RANK: Record<string, 'P0' | 'P1' | 'P2' | 'P3'> = { p0: 'P0', critical: 'P0', p1: 'P1', warning: 'P1', p2: 'P2', info: 'P2', p3: 'P3' }

export const severityKey = (s: string | undefined): 'P0' | 'P1' | 'P2' | 'P3' | '' => RANK[String(s ?? '').trim().toLowerCase()] ?? ''
export const severityText = (s: string | undefined): string => severityKey(s) || String(s || '-')
export const severityTone = (s: string | undefined): 'danger' | 'warning' | 'brand' | 'neutral' => ({ P0: 'danger', P1: 'warning', P2: 'brand', P3: 'neutral' } as const)[severityKey(s) as 'P0'] ?? 'neutral'

/** `3 秒`... of an alert's life: how long it has been firing, or how long it fired before it was resolved. */
export function lifeSeconds(e: OpsAlertEvent, now = Date.now()): number | null {
  const fired = Date.parse(e.fired_at || e.created_at || '')
  if (Number.isNaN(fired)) return null
  const resolved = e.resolved_at ? Date.parse(e.resolved_at) : NaN
  return Math.max(0, ((Number.isNaN(resolved) ? now : resolved) - fired) / 1000)
}

const SPAN_UNITS: Array<[number, string]> = [
  [86400, 'd'],
  [3600, 'h'],
  [60, 'm'],
  [0, 's']
]
/** `3h`, `12m`, `45s` (the largest unit that fits). */
export function spanText(seconds: number): string {
  const [size, unit] = SPAN_UNITS.find(([s]) => seconds >= s)!
  return `${size ? Math.floor(seconds / size) : Math.floor(seconds)}${unit}`
}

/**
 * The same rule: what the history of an alert lists. (The server's events carry no scope, no `dimensions`, so
 * the rule is all there is to tell sources apart.)
 */
export function sameSource(a: OpsAlertEvent, b: OpsAlertEvent): boolean {
  return a.rule_id === b.rule_id
}

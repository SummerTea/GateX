import type { OpsAlertEvent } from '@/api/ops'

/** P0 is the most severe; an older rule may still carry critical / warning / info (the same ladder). */
const RANK: Record<string, 'P0' | 'P1' | 'P2' | 'P3'> = { p0: 'P0', critical: 'P0', p1: 'P1', warning: 'P1', p2: 'P2', info: 'P2', p3: 'P3' }

export const severityKey = (s: string | undefined): 'P0' | 'P1' | 'P2' | 'P3' | '' => RANK[String(s ?? '').trim().toLowerCase()] ?? ''
export const severityText = (s: string | undefined): string => severityKey(s) || String(s || '-')
export const severityTone = (s: string | undefined): 'danger' | 'warning' | 'brand' | 'neutral' => ({ P0: 'danger', P1: 'warning', P2: 'brand', P3: 'neutral' } as const)[severityKey(s) as 'P0'] ?? 'neutral'

/** `platform=anthropic group_id=2` of what a rule was scoped to, or `-`. */
export function dimensionsText(e: OpsAlertEvent): string {
  const d = e.dimensions ?? {}
  const parts: string[] = []
  for (const key of ['platform', 'group_id', 'region']) {
    const v = d[key]
    if (v !== undefined && v !== null && v !== '') parts.push(`${key}=${String(v)}`)
  }
  return parts.length ? parts.join(' ') : '-'
}

/** `3 秒`... of an alert's life: how long it has been firing, or how long it fired before it was resolved. */
export function lifeSeconds(e: OpsAlertEvent, now = Date.now()): number | null {
  const fired = Date.parse(e.fired_at || e.created_at || '')
  if (Number.isNaN(fired)) return null
  const resolved = e.resolved_at ? Date.parse(e.resolved_at) : NaN
  return Math.max(0, ((Number.isNaN(resolved) ? now : resolved) - fired) / 1000)
}

/** The same rule and the same scope: what the history of an alert lists. */
export function sameSource(a: OpsAlertEvent, b: OpsAlertEvent): boolean {
  const da = a.dimensions ?? {}
  const db = b.dimensions ?? {}
  return a.rule_id === b.rule_id && String(da.platform ?? '') === String(db.platform ?? '') && (da.group_id ?? null) === (db.group_id ?? null)
}

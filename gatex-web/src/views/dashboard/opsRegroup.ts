import type { OpsErrorPoint, OpsSnapshot, OpsThroughputPoint } from '@/api/ops'
import { getZone } from '@/utils/serverZone'
import { wallOf } from '@/utils/zoned'
import { startOfDay, startOfHour, type Granularity } from './dashboardRange'

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const pad = (x: number): string => String(x).padStart(2, '0')

/** Groups points by the hour or the day (of the server's wall clock) their bucket starts in, keeping their order. */
function groupsOf<P extends { bucket_start: string }>(points: P[], g: Granularity): Array<{ start: number; points: P[] }> {
  const out: Array<{ start: number; points: P[] }> = []
  for (const p of points) {
    const ms = Date.parse(p.bucket_start)
    if (Number.isNaN(ms)) continue
    const start = g === 'day' ? startOfDay(ms) : startOfHour(ms)
    const last = out[out.length - 1]
    if (last && last.start === start) last.points.push(p)
    else out.push({ start, points: [p] })
  }
  return out
}

function throughputOf(points: OpsThroughputPoint[], g: Granularity): OpsThroughputPoint[] {
  return groupsOf(points, g).map(({ start, points: ps }) => ({
    bucket_start: new Date(start).toISOString(),
    request_count: ps.reduce((s, p) => s + n(p.request_count), 0),
    token_consumed: ps.reduce((s, p) => s + n(p.token_consumed), 0),
    switch_count: ps.reduce((s, p) => s + n(p.switch_count), 0),
    // each point's rate is its bucket's count over the bucket's length: the group's is their average
    qps: ps.reduce((s, p) => s + n(p.qps), 0) / ps.length,
    tps: ps.reduce((s, p) => s + n(p.tps), 0) / ps.length
  }))
}

const ERROR_KEYS = ['error_count_total', 'business_limited_count', 'error_count_sla', 'upstream_error_count_excl_429_529', 'upstream_429_count', 'upstream_529_count'] as const

function errorsOf(points: OpsErrorPoint[], g: Granularity): OpsErrorPoint[] {
  return groupsOf(points, g).map(({ start, points: ps }) => {
    const out = { bucket_start: new Date(start).toISOString() } as OpsErrorPoint
    for (const k of ERROR_KEYS) out[k] = ps.reduce((s, p) => s + n(p[k]), 0)
    return out
  })
}

/**
 * The snapshot's two trends in the dashboard's hours or days. Upstream picks the buckets itself (a minute up to two
 * hours, five minutes up to a day, an hour beyond: ops_dashboard_handler.go pickThroughputBucketSeconds) on UTC
 * boundaries; they are gathered into the hours or days of the server's wall clock that they start in. The counts
 * add up; QPS and TPS are the average of the buckets gathered. The platform and group breakdowns are of the whole
 * window and stay as they are. (In a zone half an hour off UTC an upstream hour straddles two of the server's: it
 * goes whole to the one it starts in.)
 */
export function regroupSnapshot(s: OpsSnapshot | null, g: Granularity): OpsSnapshot | null {
  if (!s) return s
  return {
    ...s,
    throughput_trend: { ...s.throughput_trend, bucket: g === 'day' ? '1d' : '1h', points: throughputOf(s.throughput_trend?.points ?? [], g) },
    error_trend: { ...s.error_trend, bucket: g === 'day' ? '1d' : '1h', points: errorsOf(s.error_trend?.points ?? [], g) }
  }
}

/** The label of a day bucket on the axis: `MM-DD` of the server's wall clock. */
export function zonedDayLabel(iso: string): string {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return String(iso ?? '')
  const w = wallOf(ms, getZone())
  return `${pad(w.mo)}-${pad(w.d)}`
}

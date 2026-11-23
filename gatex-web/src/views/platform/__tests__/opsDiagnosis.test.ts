import { describe, expect, it } from 'vitest'
import type { OpsOverview } from '@/api/ops'
import { diagnose, isIdle, jobFailing, maxLevel, slaLevel, usageLevel } from '../ops/diagnosis'

const base = (o: Partial<OpsOverview> = {}): OpsOverview => ({ request_count_total: 100, success_count: 100, error_count_total: 0, qps: { current: 1, peak: 2, avg: 1 }, error_rate: 0, upstream_error_rate: 0, sla: 1, health_score: 100, ...o })
const keys = (o: OpsOverview) => diagnose(o).map((d) => [d.type, d.message])

describe('diagnose (the rules of upstream\'s health card)', () => {
  it('no overview: nothing; no traffic and no errors: idle, whatever else the numbers say', () => {
    expect(diagnose(null)).toEqual([])
    expect(isIdle(base({ qps: { current: 0, peak: 0, avg: 0 }, error_rate: 0 }))).toBe(true)
    expect(keys(base({ qps: { current: 0, peak: 0, avg: 0 }, health_score: 10 }))).toEqual([['info', 'idle']])
    expect(isIdle(base({ qps: { current: 0, peak: 0, avg: 0 }, error_rate: 0.1 }))).toBe(false)
  })

  it('healthy when nothing fires', () => {
    expect(keys(base())).toEqual([['info', 'healthy']])
  })

  it('resources come first: database and Redis down, CPU and memory in two steps', () => {
    const sm = { db_ok: false, redis_ok: false, cpu_usage_percent: 91, memory_usage_percent: 86 }
    expect(keys(base({ system_metrics: sm }))).toEqual([
      ['critical', 'dbDown'],
      ['warning', 'redisDown'],
      ['critical', 'cpuCritical'],
      ['warning', 'memoryHigh']
    ])
    expect(keys(base({ system_metrics: { cpu_usage_percent: 85, memory_usage_percent: 95 } }))).toEqual([
      ['warning', 'cpuHigh'],
      ['critical', 'memoryCritical']
    ])
    expect(keys(base({ system_metrics: { cpu_usage_percent: 80, memory_usage_percent: 85 } }))).toEqual([['info', 'healthy']])
  })

  it('latency and the error rates, then the SLA, then the score', () => {
    expect(keys(base({ ttft: { p99_ms: 501 } }))).toEqual([['warning', 'ttftHigh']])
    expect(keys(base({ ttft: { p99_ms: 500 } }))).toEqual([['info', 'healthy']])
    expect(keys(base({ upstream_error_rate: 0.06, error_rate: 0.04, sla: 0.85, health_score: 50 }))).toEqual([
      ['critical', 'upstreamCritical'],
      ['critical', 'errorHigh'],
      ['critical', 'slaCritical'],
      ['critical', 'healthCritical']
    ])
    expect(keys(base({ upstream_error_rate: 0.03, error_rate: 0.01, sla: 0.95, health_score: 80 }))).toEqual([
      ['warning', 'upstreamHigh'],
      ['warning', 'errorElevated'],
      ['warning', 'slaLow'],
      ['warning', 'healthLow']
    ])
  })

  it('an item carries its message, its impact and (except idle and healthy) an action, with the figures it names', () => {
    const [d] = diagnose(base({ error_rate: 0.04 }))
    expect(d).toMatchObject({ message: 'errorHigh', impact: 'errorHighImpact', action: 'errorHighAction', values: { rate: '4.00' } })
    expect(diagnose(base())[0].action).toBeUndefined()
  })
})

describe('thresholds', () => {
  it('the SLA is higher-is-better: under the minimum is critical, within 0.1 above it a warning; no threshold or no SLA is normal', () => {
    expect(slaLevel(99.4, { sla_percent_min: 99.5 })).toBe('critical')
    expect(slaLevel(99.5, { sla_percent_min: 99.5 })).toBe('warning')
    expect(slaLevel(99.59, { sla_percent_min: 99.5 })).toBe('warning')
    expect(slaLevel(99.6, { sla_percent_min: 99.5 })).toBe('normal')
    expect(slaLevel(50, {})).toBe('normal')
    expect(slaLevel(50, null)).toBe('normal')
    expect(slaLevel(null, { sla_percent_min: 99 })).toBe('normal')
  })

  it('the others are lower-is-better: the maximum is critical, from 80 % of it a warning', () => {
    expect(maxLevel(1, 1)).toBe('critical')
    expect(maxLevel(0.8, 1)).toBe('warning')
    expect(maxLevel(0.79, 1)).toBe('normal')
    expect(maxLevel(5, null)).toBe('normal')
    expect(maxLevel(undefined, 1)).toBe('normal')
  })

  it('resource gauges and jobs', () => {
    expect(usageLevel(95, 80, 95)).toBe('critical')
    expect(usageLevel(80, 80, 95)).toBe('warning')
    expect(usageLevel(null, 80, 95)).toBe('normal')
    expect(jobFailing({ last_error_at: '2026-11-23T10:00:00Z', last_success_at: '2026-11-23T09:00:00Z' })).toBe(true)
    expect(jobFailing({ last_error_at: '2026-11-23T08:00:00Z', last_success_at: '2026-11-23T09:00:00Z' })).toBe(false)
    expect(jobFailing({ last_error_at: '2026-11-23T08:00:00Z' })).toBe(true)
    expect(jobFailing({ last_success_at: '2026-11-23T08:00:00Z' })).toBe(false)
  })
})

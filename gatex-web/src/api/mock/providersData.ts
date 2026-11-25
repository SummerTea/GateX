/**
 * Mock of the south-bound reads (GET /gatex/admin/dashboard/model-providers, model-providers/:account_id,
 * active-members, error-days; backend/internal/gatex/usage/model_providers.go, error_days.go, active_members.go).
 *
 * The requests of a model are the dashboard's own rows (dashboardData.ts), each served by ONE account (a smooth weighted
 * round robin over the shares below), so the tokens of the accounts add up to the model's in the model split. The
 * accounts differ in speed, in failed attempts (the contract's `failed_attempts`, which has no rows to come from here)
 * and one of them is deleted. Errors can be switched off (`setMockProviderErrors`), as the server does when ops logging
 * is off or the window starts before the error log retention: every rate is then null.
 */
import { dayText, wallOf, wallToMs } from '@/utils/zoned'
import type { Row } from './dashboardData'

interface Account {
  id: number
  name: string
  platform: string
  deleted: boolean
  share: number
  upstream: string
  other: number
  /** Multiplies the first-token and total time of the account's requests. */
  slow: number
  /** Share of the attempts that fail (failed / (served + failed)). */
  fail: number
  /** The last bucket with requests is a bad one (more than 20 % errors). */
  burst?: boolean
}

const ACCOUNTS: Record<string, Account[]> = {
  'claude-sonnet-4-5': [
    { id: 1, name: 'anthropic-main', platform: 'anthropic', deleted: false, share: 0.6, upstream: 'claude-sonnet-4-5-20250929', other: 0, slow: 1, fail: 0.01 },
    { id: 3, name: 'anthropic-backup', platform: 'anthropic', deleted: false, share: 0.3, upstream: 'claude-sonnet-4-5-20250929', other: 1, slow: 4.5, fail: 0.12, burst: true },
    { id: 9, name: 'anthropic-legacy', platform: 'anthropic', deleted: true, share: 0.1, upstream: 'claude-sonnet-4-5', other: 0, slow: 2, fail: 0.3 }
  ],
  'gpt-5': [
    { id: 5, name: 'openai-main', platform: 'openai', deleted: false, share: 0.7, upstream: 'gpt-5', other: 0, slow: 1, fail: 0.02 },
    { id: 6, name: 'openai-azure', platform: 'openai', deleted: false, share: 0.3, upstream: 'gpt-5-2025-08-07', other: 2, slow: 1.6, fail: 0.05 }
  ],
  'claude-haiku-4-5': [{ id: 1, name: 'anthropic-main', platform: 'anthropic', deleted: false, share: 1, upstream: 'claude-haiku-4-5-20251001', other: 0, slow: 1, fail: 0.02 }]
}
const accountsOf = (model: string): Account[] => ACCOUNTS[model] ?? [{ id: 1, name: 'anthropic-main', platform: 'anthropic', deleted: false, share: 1, upstream: model, other: 0, slow: 1, fail: 0.01 }]

export interface MockErrorsInfo {
  available: boolean
  reason: '' | 'ops_disabled' | 'before_retention'
  retention_days: number | null
  dropped_attempts: number
}
let errorsInfo: MockErrorsInfo = { available: true, reason: '', retention_days: null, dropped_attempts: 0 }
/** Test hook: whether the failed attempts can be trusted (default: they can), and why not. */
export function setMockProviderErrors(next: Partial<MockErrorsInfo> | null): void {
  errorsInfo = { available: true, reason: '', retention_days: null, dropped_attempts: 0, ...(next ?? {}) }
}
const availableNow = (): boolean => errorsInfo.available

const round2 = (v: number): number => Math.round(v * 100) / 100
const pad = (n: number): string => String(n).padStart(2, '0')

/** The buckets of a window as the server keys them: `YYYY-MM-DD`, or `YYYY-MM-DD HH:00`. */
export function bucketKeysOf(start: number, end: number, zone: string, hourly: boolean): string[] {
  const keys: string[] = []
  const w = wallOf(start, zone)
  if (hourly) {
    for (let at = wallToMs(w.y, w.mo, w.d, w.h, 0, zone); at < end && keys.length < 200; at += 3600_000) keys.push(`${dayText(at, zone)} ${pad(wallOf(at, zone).h)}:00`)
  } else {
    for (let i = 0; i < 100; i++) {
      const at = wallToMs(w.y, w.mo, w.d + i, 0, 0, zone)
      if (at >= end) break
      keys.push(dayText(at, zone))
    }
  }
  return [...new Set(keys)]
}
const keyOf = (ms: number, zone: string, hourly: boolean): string => (hourly ? `${dayText(ms, zone)} ${pad(wallOf(ms, zone).h)}:00` : dayText(ms, zone))

/** percentile_cont (linear interpolation) of the sorted values; null without samples. */
function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null
  const at = p * (sorted.length - 1)
  const lo = Math.floor(at)
  const hi = Math.ceil(at)
  return round2(sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo))
}
function dist(values: number[], descending: boolean) {
  const v = values.filter((x) => x > 0).sort((a, b) => (descending ? b - a : a - b))
  return { samples: v.length, avg: v.length ? round2(v.reduce((s, x) => s + x, 0) / v.length) : null, p50: percentile(v, 0.5), p75: percentile(v, 0.75), p90: percentile(v, 0.9), p95: percentile(v, 0.95), p99: percentile(v, 0.99) }
}
const sum = (list: Row[], f: (r: Row) => number): number => list.reduce((s, r) => s + f(r), 0)

/** Which account served each row: a smooth weighted round robin, in time order. */
function assign(list: Row[], accounts: Account[]): Map<number, Row[]> {
  const out = new Map(accounts.map((a) => [a.id, [] as Row[]]))
  const credit = new Map(accounts.map((a) => [a.id, 0]))
  for (const r of list.slice().sort((a, b) => a.at - b.at)) {
    for (const a of accounts) credit.set(a.id, credit.get(a.id)! + a.share)
    let pick = accounts[0]
    for (const a of accounts) if (credit.get(a.id)! > credit.get(pick.id)!) pick = a
    credit.set(pick.id, credit.get(pick.id)! - 1)
    out.get(pick.id)!.push(r)
  }
  return out
}

/** The metrics of a request as the account served it. */
const ttftOf = (r: Row, a: Account): number => (r.ttft > 0 ? Math.round(r.ttft * a.slow) : 0)
const durationOf = (r: Row, a: Account): number => Math.round(r.duration * a.slow)
/** AIStack's sample condition for the TPOT and the rate: streamed, first token seen, at least 10 output tokens, finished after it. */
const sampled = (r: Row, a: Account): boolean => r.stream && ttftOf(r, a) > 0 && r.output >= 10 && durationOf(r, a) > ttftOf(r, a)
const failedOf = (served: number, a: Account): number => Math.round((served * a.fail) / (1 - a.fail))

function barOf(list: Row[], a: Account, keys: string[], zone: string, hourly: boolean) {
  const by = new Map<string, Row[]>()
  for (const r of list) by.set(keyOf(r.at, zone, hourly), [...(by.get(keyOf(r.at, zone, hourly)) ?? []), r])
  const lastServed = [...keys].reverse().find((k) => (by.get(k) ?? []).length > 0)
  return keys.map((start) => {
    const rs = by.get(start) ?? []
    const ttfts = rs.map((r) => ttftOf(r, a)).filter((x) => x > 0)
    const errors = availableNow() ? (a.burst && start === lastServed ? rs.length * 2 : failedOf(rs.length, a)) : null
    return { start, requests: rs.length, errors, ttft_ms: ttfts.length ? Math.round(ttfts.reduce((s, x) => s + x, 0) / ttfts.length) : null }
  })
}

function stat(a: Account, list: Row[], modelTokens: number, keys: string[], zone: string, hourly: boolean) {
  const tokens = (r: Row): number => r.input + r.output + r.cacheCreation + r.cacheRead
  const requests = list.length
  const failed = availableNow() ? failedOf(requests, a) : null
  const prompt = sum(list, (r) => r.input + r.cacheCreation + r.cacheRead)
  const total = sum(list, tokens)
  const s = list.filter((r) => sampled(r, a))
  return {
    account_id: a.id,
    name: a.name,
    platform: a.platform,
    deleted: a.deleted,
    upstream_model: a.upstream,
    upstream_model_requests: requests,
    other_upstream_models: a.other,
    requests,
    failed_attempts: failed,
    success_rate: failed === null ? null : requests + failed > 0 ? round2((requests / (requests + failed)) * 10000) / 10000 : null,
    input_tokens: sum(list, (r) => r.input),
    cache_creation_tokens: sum(list, (r) => r.cacheCreation),
    cache_read_tokens: sum(list, (r) => r.cacheRead),
    output_tokens: sum(list, (r) => r.output),
    prompt_tokens: prompt,
    total_tokens: total,
    token_share: modelTokens > 0 ? total / modelTokens : 0,
    cache_hit_rate: prompt > 0 ? sum(list, (r) => r.cacheRead) / prompt : null,
    isl: requests ? round2(prompt / requests) : null,
    osl: requests ? round2(sum(list, (r) => r.output) / requests) : null,
    cost: round2(sum(list, (r) => r.cost)),
    actual_cost: round2(sum(list, (r) => r.actual)),
    account_cost: round2(sum(list, (r) => r.cost)),
    ttft: dist(list.map((r) => ttftOf(r, a)), false),
    tpot: dist(s.map((r) => (durationOf(r, a) - ttftOf(r, a)) / r.output), false),
    output_rate: dist(s.map((r) => (r.output * 1000) / (durationOf(r, a) - ttftOf(r, a))), true),
    duration: dist(list.map((r) => durationOf(r, a)), false),
    bar: barOf(list, a, keys, zone, hourly)
  }
}

const info = () => ({ ...errorsInfo })

export function modelProviders(model: string, list: Row[], start: number, end: number, zone: string, hourly: boolean) {
  const accounts = accountsOf(model)
  const assigned = assign(list, accounts)
  const keys = bucketKeysOf(start, end, zone, hourly)
  const modelTokens = sum(list, (r) => r.input + r.output + r.cacheCreation + r.cacheRead)
  const providers = accounts
    .map((a) => stat(a, assigned.get(a.id)!, modelTokens, keys, zone, hourly))
    .filter((p) => p.requests > 0)
    .sort((a, b) => b.total_tokens - a.total_tokens || a.account_id - b.account_id)
  const failedAttempts = providers.reduce((s, p) => s + (p.failed_attempts ?? 0), 0)
  const finalFailed = Math.round(list.length * 0.02)
  const ok = availableNow()
  return {
    model,
    granularity: hourly ? 'hour' : 'day',
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    buckets: keys,
    errors: info(),
    model_availability: {
      requests: list.length,
      final_failed: ok ? finalFailed : null,
      recovered: ok ? Math.round(failedAttempts * 0.8) : null,
      rate: ok ? (list.length + finalFailed > 0 ? round2((list.length / (list.length + finalFailed)) * 10000) / 10000 : null) : null
    },
    total_tokens: modelTokens,
    providers
  }
}

/** The account of the model, or null. */
export function providerDetail(model: string, accountId: number, list: Row[], start: number, end: number, zone: string, hourly: boolean) {
  const all = modelProviders(model, list, start, end, zone, hourly)
  const provider = all.providers.find((p) => p.account_id === accountId)
  if (!provider) return null
  const a = accountsOf(model).find((x) => x.id === accountId)!
  const mine = assign(list, accountsOf(model)).get(accountId)!
  const trend = all.buckets.map((key, i) => {
    const rs = mine.filter((r) => keyOf(r.at, zone, hourly) === key)
    const s = rs.filter((r) => sampled(r, a))
    const ttft = dist(rs.map((r) => ttftOf(r, a)), false)
    const rate = dist(s.map((r) => (r.output * 1000) / (durationOf(r, a) - ttftOf(r, a))), true)
    return { start: key, requests: rs.length, errors: provider.bar[i].errors, ttft_p50: ttft.p50, ttft_p90: ttft.p90, output_rate_p50: rate.p50, output_rate_p90: rate.p90, duration_avg: dist(rs.map((r) => durationOf(r, a)), false).avg }
  })
  const chains = [{ chain: a.upstream === model ? model : `${model} → ${a.upstream}`, requests: provider.requests }]
  return {
    model,
    granularity: all.granularity,
    start: all.start,
    end: all.end,
    buckets: all.buckets,
    errors: all.errors,
    provider,
    mapping_chains: a.other > 0 ? [{ ...chains[0], requests: Math.max(1, provider.requests - 1) }, { chain: `${model} → ${a.upstream}-preview`, requests: Math.min(1, provider.requests) }] : chains,
    trend
  }
}

export function activeMembers(zone: string, now = Date.now()) {
  const w = wallOf(now, zone)
  return { today_active: 9, yesterday_active: 14, month_active: 31, today: dayText(now, zone), month_start: `${w.y}-${pad(w.mo)}-01`, timezone: zone }
}

/** The request errors by day and status code, as the server answers: the top codes, the rest as `other`; unavailable: nothing. */
export function errorDays(start: number, end: number, zone: string) {
  const base = { start: new Date(start).toISOString(), end: new Date(end).toISOString(), errors: info() }
  if (!availableNow()) return { ...base, total: null, codes: [] as number[], days: [] as Array<{ day: string; total: number; counts: number[]; other: number }> }
  const codes = [502, 429, 500, 401]
  const days = bucketKeysOf(start, end, zone, false).map((day, i) => {
    const counts = [(i * 3 + 5) % 7 + 2, (i * 2) % 5 + 1, (i + 1) % 3, (i * 5) % 4]
    const other = i % 4 === 0 ? 1 : 0
    return { day, total: counts.reduce((s, n) => s + n, 0) + other, counts, other }
  })
  return { ...base, total: days.reduce((s, d) => s + d.total, 0), codes, days }
}

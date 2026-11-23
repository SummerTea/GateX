/**
 * Mock of the platform dashboard reads: upstream's (GET /admin/dashboard/trend, /models) and GateX's
 * (GET /gatex/admin/dashboard/latency-summary, latency-trend, users-ranking).
 *
 * Both are computed from ONE set of request rows (a few requests at :20 past 09, 10 and 15 o'clock of every
 * day), so the two sides agree the way the real ones do over usage_logs. The contracts are the servers':
 *  - upstream (handler/admin/dashboard_handler.go parseTimeRange): only `start_date`/`end_date`, WHOLE days, the end
 *    day included; a bucket is returned only when it has rows; `model` narrows the trend only, the model split
 *    ignores it; hour buckets are `YYYY-MM-DD HH:00`, day buckets `YYYY-MM-DD`.
 *  - GateX (gatex/httpapi/handlers_dashboard.go, usage/dashboard.go): `start_time`/`end_time` both required, the
 *    half-open range [start, end), at most 93 days, hourly buckets at most 7 days; the model filter is the raw
 *    column; only buckets with rows; sort_by cost|requests|tokens, limit 1..50 (default 12); 403 unless the caller
 *    is the platform administrator.
 */
type Req = { url?: string; headers: unknown; params?: unknown }
type Handler = (config: Req, body: unknown) => unknown

export interface DashboardCtx {
  platform: (config: Req) => boolean
  fail: (status: number, reason: string, message: string) => never
}

const q = (c: Req) => (c.params ?? {}) as Record<string, string | number | undefined>
const pad = (n: number): string => String(n).padStart(2, '0')
const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const hourKey = (d: Date): string => `${dayKey(d)} ${pad(d.getHours())}:00`

/** An instant as the server reads it: RFC 3339, or a wall-clock `YYYY-MM-DD[T ]HH:mm` / `YYYY-MM-DD` in the caller's zone (the test zone). */
function wall(raw: string): Date | null {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(raw)) {
    const t = Date.parse(raw)
    return Number.isNaN(t) ? null : new Date(t)
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?$/.exec(raw)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0))
  return Number.isNaN(d.getTime()) ? null : d
}

/** Who made the requests: three people of the seed and one upstream user that is no GateX member row. */
export const MOCK_USERS: Record<number, { email: string; username: string }> = {
  1002: { email: 'rd-alice@gatex.dev', username: 'Alice' },
  1004: { email: 'rd-bob@gatex.dev', username: 'Bob' },
  1001: { email: 'admin@gatex.dev', username: 'Admin' },
  9001: { email: 'legacy@upstream.invalid', username: '' }
}
/** Their API keys (name by id). */
export const MOCK_KEYS: Record<number, { user: number; name: string }> = {
  11: { user: 1002, name: 'Alice 主密钥' },
  12: { user: 1002, name: 'Alice 脚本' },
  21: { user: 1004, name: 'Bob 密钥' },
  1: { user: 1001, name: 'Admin 密钥' },
  91: { user: 9001, name: '旧密钥' }
}

interface Row {
  at: Date
  user: number
  key: number
  model: string
  input: number
  output: number
  cacheCreation: number
  cacheRead: number
  cost: number
  actual: number
  /** First-token and total time in ms; the first token is 0 for a request that was not streamed. */
  ttft: number
  duration: number
  stream: boolean
}

const SLOTS = [9, 10, 15]
const TEMPLATES: Array<Omit<Row, 'at'>> = [
  { user: 1002, key: 11, model: 'claude-sonnet-4-5', input: 4000, output: 1000, cacheCreation: 0, cacheRead: 6000, cost: 1.2, actual: 1, ttft: 300, duration: 2300, stream: true },
  { user: 1004, key: 21, model: 'gpt-5', input: 3000, output: 800, cacheCreation: 0, cacheRead: 0, cost: 0.8, actual: 0.6, ttft: 500, duration: 3100, stream: true },
  { user: 1002, key: 12, model: 'claude-haiku-4-5', input: 500, output: 200, cacheCreation: 0, cacheRead: 100, cost: 0.1, actual: 0.08, ttft: 0, duration: 900, stream: false },
  { user: 1001, key: 1, model: 'gpt-5', input: 1200, output: 300, cacheCreation: 100, cacheRead: 400, cost: 0.4, actual: 0.3, ttft: 700, duration: 4000, stream: true },
  { user: 9001, key: 91, model: 'claude-haiku-4-5', input: 90, output: 5, cacheCreation: 0, cacheRead: 0, cost: 0.01, actual: 0.01, ttft: 150, duration: 400, stream: true }
]

/** Every request row in [from, to). The hours differ a little so a trend is not a straight line. */
function rows(from: Date, to: Date): Row[] {
  const out: Row[] = []
  const last = new Date(to.getFullYear(), to.getMonth(), to.getDate())
  for (let d = new Date(from.getFullYear(), from.getMonth(), from.getDate()); d <= last && out.length < 20000; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    SLOTS.forEach((h, s) => {
      const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, 20)
      if (at < from || at >= to) return
      const k = 1 + s * 0.1
      for (const t of TEMPLATES) out.push({ ...t, at, input: Math.round(t.input * k), output: Math.round(t.output * k), ttft: t.ttft ? Math.round(t.ttft * k) : 0, duration: Math.round(t.duration * k) })
    })
  }
  return out
}

const tokensOf = (r: Row): number => r.input + r.output + r.cacheCreation + r.cacheRead
const round2 = (v: number): number => Math.round(v * 100) / 100

interface Filter {
  user?: number
  key?: number
  model?: string
}
const filterOf = (c: Req): Filter => ({
  user: q(c).user_id ? Number(q(c).user_id) : undefined,
  key: q(c).api_key_id ? Number(q(c).api_key_id) : undefined,
  model: q(c).model ? String(q(c).model) : undefined
})
const matches = (r: Row, f: Filter, withModel = true): boolean => (!f.user || r.user === f.user) && (!f.key || r.key === f.key) && (!withModel || !f.model || r.model === f.model)

/** percentile_cont over the sorted values (linear interpolation); null without samples. */
function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null
  const at = p * (sorted.length - 1)
  const lo = Math.floor(at)
  const hi = Math.ceil(at)
  return round2(sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo))
}
function statsOf(values: number[], descending: boolean, unit: 'ms' | 'rate') {
  const sorted = values.filter((v) => v > 0).sort((a, b) => (descending ? b - a : a - b))
  const avg = sorted.length ? round2(sorted.reduce((s, v) => s + v, 0) / sorted.length) : null
  const k = unit === 'ms' ? '_ms' : ''
  return { sample_count: sorted.length, [`avg${k}`]: avg, [`p50${k}`]: percentile(sorted, 0.5), [`p90${k}`]: percentile(sorted, 0.9), [`p95${k}`]: percentile(sorted, 0.95), [`p99${k}`]: percentile(sorted, 0.99) }
}

export function dashboardRoutes(ctx: DashboardCtx): Record<string, Handler> {
  const admin = (c: Req) => {
    if (!ctx.platform(c)) ctx.fail(403, 'FORBIDDEN', 'Admin access required')
  }

  /** Upstream's whole days: `start_date`, and `end_date` INCLUDED. Absent or unreadable = the last seven days. */
  const upstreamWindow = (c: Req): { from: Date; to: Date } => {
    const s = wall(String(q(c).start_date ?? ''))
    const e = wall(String(q(c).end_date ?? ''))
    const now = new Date()
    const from = s ?? new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7)
    const to = e ? new Date(e.getFullYear(), e.getMonth(), e.getDate() + 1) : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    return { from, to }
  }

  /** GateX's window: both required, [start, end), at most 93 days. */
  const gatexWindow = (c: Req): { start: Date; end: Date } => {
    admin(c)
    const rs = String(q(c).start_time ?? '').trim()
    const re = String(q(c).end_time ?? '').trim()
    if (!rs || !re) ctx.fail(400, 'GATEX_INVALID_REQUEST', 'start_time and end_time are required')
    const start = wall(rs)
    if (!start) ctx.fail(400, 'GATEX_INVALID_REQUEST', 'invalid start_time')
    const end = wall(re)
    if (!end) ctx.fail(400, 'GATEX_INVALID_REQUEST', 'invalid end_time')
    return { start, end }
  }
  const checkRange = (start: Date, end: Date): void => {
    if (end.getTime() <= start.getTime()) ctx.fail(400, 'GATEX_INVALID_RANGE', 'end must be after start')
    if (end.getTime() - start.getTime() > 93 * 86400000) ctx.fail(400, 'GATEX_RANGE_TOO_LARGE', 'the time range exceeds 93 days')
  }

  return {
    /** Upstream: the keys of one user, paged (the real rows also carry the key itself, which no page reads). */
    'GET /admin/users/:id/api-keys': (c) => {
      admin(c)
      const userId = Number(/\/admin\/users\/(\d+)\//.exec(String(c.url))?.[1])
      const page = Math.max(1, Number(q(c).page) || 1)
      const size = Math.max(1, Number(q(c).page_size) || 20)
      const all = Object.entries(MOCK_KEYS)
        .filter(([, k]) => k.user === userId)
        .map(([id, k]) => ({ id: Number(id), user_id: userId, key: `sk-mock-secret-${id}`, name: k.name, status: Number(id) === 12 ? 'inactive' : 'active' }))
      return { items: all.slice((page - 1) * size, page * size), total: all.length, page, page_size: size, pages: Math.max(1, Math.ceil(all.length / size)) }
    },

    /** Upstream: buckets with rows only, by day or hour; `model` narrows it. */
    'GET /admin/dashboard/trend': (c) => {
      admin(c)
      const { from, to } = upstreamWindow(c)
      const hourly = q(c).granularity === 'hour'
      const f = filterOf(c)
      const buckets = new Map<string, Row[]>()
      for (const r of rows(from, to).filter((x) => matches(x, f))) {
        const key = hourly ? hourKey(r.at) : dayKey(r.at)
        buckets.set(key, [...(buckets.get(key) ?? []), r])
      }
      const trend = [...buckets.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, list]) => ({
          date,
          requests: list.length,
          input_tokens: list.reduce((s, r) => s + r.input, 0),
          output_tokens: list.reduce((s, r) => s + r.output, 0),
          cache_creation_tokens: list.reduce((s, r) => s + r.cacheCreation, 0),
          cache_read_tokens: list.reduce((s, r) => s + r.cacheRead, 0),
          total_tokens: list.reduce((s, r) => s + tokensOf(r), 0),
          cost: round2(list.reduce((s, r) => s + r.cost, 0)),
          actual_cost: round2(list.reduce((s, r) => s + r.actual, 0))
        }))
      return { trend, start_date: q(c).start_date, end_date: q(c).end_date, granularity: hourly ? 'hour' : 'day' }
    },
    /** Upstream: the model split of the days; it does not read `model`. */
    'GET /admin/dashboard/models': (c) => {
      admin(c)
      const { from, to } = upstreamWindow(c)
      const f = filterOf(c)
      const byModel = new Map<string, Row[]>()
      for (const r of rows(from, to).filter((x) => matches(x, f, false))) byModel.set(r.model, [...(byModel.get(r.model) ?? []), r])
      const models = [...byModel.entries()]
        .map(([model, list]) => ({
          model,
          requests: list.length,
          input_tokens: list.reduce((s, r) => s + r.input, 0),
          output_tokens: list.reduce((s, r) => s + r.output, 0),
          cache_creation_tokens: list.reduce((s, r) => s + r.cacheCreation, 0),
          cache_read_tokens: list.reduce((s, r) => s + r.cacheRead, 0),
          total_tokens: list.reduce((s, r) => s + tokensOf(r), 0),
          cost: round2(list.reduce((s, r) => s + r.cost, 0)),
          actual_cost: round2(list.reduce((s, r) => s + r.actual, 0))
        }))
        .sort((a, b) => b.total_tokens - a.total_tokens)
      return { models, start_date: q(c).start_date, end_date: q(c).end_date }
    },

    'GET /gatex/admin/dashboard/latency-summary': (c) => {
      const { start, end } = gatexWindow(c)
      checkRange(start, end)
      const list = rows(start, end).filter((r) => matches(r, filterOf(c)))
      // AIStack's sample condition for TPOT and the rate: streamed, first token seen, at least 10 output tokens, finished after it.
      const sample = list.filter((r) => r.stream && r.ttft > 0 && r.output >= 10 && r.duration > r.ttft)
      return {
        ttft: statsOf(list.map((r) => r.ttft), false, 'ms'),
        tpot: statsOf(sample.map((r) => (r.duration - r.ttft) / r.output), false, 'ms'),
        duration: statsOf(list.map((r) => r.duration), false, 'ms'),
        tokens_per_second: statsOf(sample.map((r) => (r.output * 1000) / (r.duration - r.ttft)), true, 'rate')
      }
    },

    'GET /gatex/admin/dashboard/latency-trend': (c) => {
      const { start, end } = gatexWindow(c)
      const gran = String(q(c).granularity ?? '') || 'day'
      if (gran !== 'day' && gran !== 'hour') ctx.fail(400, 'GATEX_INVALID_REQUEST', 'invalid granularity')
      checkRange(start, end)
      if (gran === 'hour' && end.getTime() - start.getTime() > 7 * 86400000) ctx.fail(400, 'GATEX_HOURLY_RANGE_TOO_LARGE', 'hourly buckets are limited to a range of 7 days')
      const buckets = new Map<string, Row[]>()
      for (const r of rows(start, end).filter((x) => matches(x, filterOf(c)))) {
        const key = gran === 'hour' ? hourKey(r.at) : dayKey(r.at)
        buckets.set(key, [...(buckets.get(key) ?? []), r])
      }
      const mean = (xs: number[]): number | null => (xs.length ? round2(xs.reduce((s, v) => s + v, 0) / xs.length) : null)
      return {
        granularity: gran,
        buckets: [...buckets.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, list]) => ({
            date,
            average_ttft_ms: mean(list.filter((r) => r.ttft > 0).map((r) => r.ttft)),
            ttft_sample_count: list.filter((r) => r.ttft > 0).length,
            average_duration_ms: mean(list.filter((r) => r.duration > 0).map((r) => r.duration))
          }))
      }
    },

    'GET /gatex/admin/dashboard/users-ranking': (c) => {
      const { start, end } = gatexWindow(c)
      checkRange(start, end)
      const sortBy = String(q(c).sort_by ?? '') || 'cost'
      if (!['cost', 'requests', 'tokens'].includes(sortBy)) ctx.fail(400, 'GATEX_INVALID_REQUEST', 'sort_by must be cost, requests or tokens')
      let limit = 12
      if (q(c).limit !== undefined) {
        if (!/^\d+$/.test(String(q(c).limit)) || Number(q(c).limit) < 1 || Number(q(c).limit) > 50) ctx.fail(400, 'GATEX_INVALID_REQUEST', 'limit must be between 1 and 50')
        limit = Number(q(c).limit)
      }
      const list = rows(start, end)
      const byUser = new Map<number, Row[]>()
      for (const r of list) byUser.set(r.user, [...(byUser.get(r.user) ?? []), r])
      const all = [...byUser.entries()].map(([user_id, rs]) => ({
        user_id,
        email: MOCK_USERS[user_id]?.email ?? '',
        username: MOCK_USERS[user_id]?.username ?? '',
        actual_cost: round2(rs.reduce((s, r) => s + r.actual, 0)),
        requests: rs.length,
        tokens: rs.reduce((s, r) => s + tokensOf(r), 0)
      }))
      // The measure first, then upstream's own order (cost, tokens), then the id.
      const order: Record<string, (a: (typeof all)[number], b: (typeof all)[number]) => number> = {
        cost: (a, b) => b.actual_cost - a.actual_cost || b.tokens - a.tokens || a.user_id - b.user_id,
        requests: (a, b) => b.requests - a.requests || b.actual_cost - a.actual_cost || b.tokens - a.tokens || a.user_id - b.user_id,
        tokens: (a, b) => b.tokens - a.tokens || b.actual_cost - a.actual_cost || a.user_id - b.user_id
      }
      return {
        ranking: all.sort(order[sortBy]).slice(0, limit),
        total_actual_cost: round2(all.reduce((s, u) => s + u.actual_cost, 0)),
        total_requests: all.reduce((s, u) => s + u.requests, 0),
        total_tokens: all.reduce((s, u) => s + u.tokens, 0),
        sort_by: sortBy,
        start_date: dayKey(start),
        end_date: dayKey(new Date(end.getTime() - 1))
      }
    }
  }
}

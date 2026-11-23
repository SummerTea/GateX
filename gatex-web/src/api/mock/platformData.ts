/**
 * Mock of the upstream endpoints behind 模型目录, the platform dashboard, 运维监控, 公告 and 审计日志
 * (GET /model-plaza, /admin/dashboard/*, /admin/ops/*, /announcements, /admin/announcements, /admin/audit-logs).
 * Shapes and refusals mirror backend/internal/handler (model_plaza_handler.go, admin/dashboard_handler.go,
 * admin/ops_*.go, announcement_handler.go, admin/announcement_handler.go, admin/audit_log_handler.go).
 */
import type { Announcement, AnnouncementBody, AnnouncementReadRow, UserAnnouncement } from '../announcements'
import type { AuditLog } from '../audit'
import type { ModelPlaza } from '../modelPlaza'
import type { OpsRequestError } from '../ops'
import type { PaginatedResponse } from '../types'
import { mockFlags } from './adminData'
import { people } from './seed'

/** A response whose body is this exact text (what a real server puts on the wire), not an object. */
export class MockText {
  constructor(readonly text: string) {}
}

export interface PlatformCtx {
  platform: (config: Req) => boolean
  /** The upstream user of the caller (one per team membership). */
  nativeId: (config: Req) => number
  fail: (status: number, reason: string, message: string) => never
}

interface Req {
  url?: string
  headers: unknown
  params?: unknown
}
type Handler = (config: Req, body: unknown) => unknown

const q = (c: Req) => (c.params ?? {}) as Record<string, string | number | undefined>
const idOf = (c: Req, after: string): number => Number(new RegExp(`/${after}/(\\d+)`).exec(String(c.url))?.[1])
function paged<T>(c: Req, all: T[]): PaginatedResponse<T> {
  const page = Math.max(1, Number(q(c).page) || 1)
  const size = Math.max(1, Number(q(c).page_size) || 20)
  return { items: all.slice((page - 1) * size, page * size), total: all.length, page, page_size: size, pages: Math.max(1, Math.ceil(all.length / size)) }
}
const ago = (minutes: number): string => new Date(Date.now() - minutes * 60000).toISOString()

/* ---------------------------------------------------------------- model plaza */

const defaultPlaza = (): ModelPlaza => ({
  description: '价格单位为 **美元 / 百万 token**，以实际扣费为准。',
  groups: [
    {
      id: 1,
      name: 'Claude 标准',
      description: '研发团队默认分组',
      platform: 'anthropic',
      subscription_type: 'standard',
      rate_multiplier: 1,
      peak_rate_enabled: false,
      peak_start: '',
      peak_end: '',
      peak_rate_multiplier: 1,
      is_exclusive: false,
      models: [
        {
          name: 'claude-sonnet-4-5',
          platform: 'anthropic',
          pricing: { billing_mode: 'token', input_price: 3e-6, output_price: 15e-6, cache_write_price: 3.75e-6, cache_read_price: 0.3e-6, per_request_price: null },
          official_pricing: { input_price: 3e-6, output_price: 15e-6, cache_write_price: 3.75e-6, cache_read_price: 0.3e-6 }
        },
        {
          name: 'claude-haiku-4-5',
          platform: 'anthropic',
          pricing: { billing_mode: 'token', input_price: 1e-6, output_price: 5e-6, cache_write_price: 1.25e-6, cache_read_price: 0.1e-6, per_request_price: null },
          official_pricing: { input_price: 1e-6, output_price: 5e-6, cache_write_price: 1.25e-6, cache_read_price: 0.1e-6 }
        }
      ]
    },
    {
      id: 2,
      name: 'OpenAI 高峰',
      description: '',
      platform: 'openai',
      subscription_type: 'standard',
      rate_multiplier: 1.5,
      peak_rate_enabled: true,
      peak_start: '09:00',
      peak_end: '18:00',
      peak_rate_multiplier: 2,
      is_exclusive: false,
      models: [
        {
          name: 'gpt-5',
          platform: 'openai',
          pricing: { billing_mode: 'token', input_price: 1.25e-6, output_price: 10e-6, cache_write_price: null, cache_read_price: 0.125e-6, per_request_price: null },
          official_pricing: { input_price: 1.25e-6, output_price: 10e-6, cache_write_price: null, cache_read_price: 0.125e-6 },
          time_pricing: { timezone: 'Asia/Shanghai', weekdays_only: true, periods: [{ start_time: '00:00', end_time: '08:00', multiplier: 0.5 }] }
        },
        {
          name: 'gpt-image-1',
          platform: 'openai',
          pricing: { billing_mode: 'per_request', input_price: null, output_price: null, cache_write_price: null, cache_read_price: null, per_request_price: 0.04 },
          official_pricing: null
        }
      ]
    }
  ]
})
let plaza = defaultPlaza()

/** Replace what GET /model-plaza answers (e.g. no groups at all). */
export function setMockPlaza(next: ModelPlaza): void {
  plaza = next
}

/* ---------------------------------------------------------------- announcements */

interface StoredAnnouncement extends Announcement {
  reads: Map<number, string>
}
const seedAnnouncements = (): StoredAnnouncement[] => [
  {
    id: 1,
    title: '周六凌晨维护',
    content: '# 维护窗口\n\n周六 **02:00–04:00** 暂停服务。\n\n- 密钥不受影响\n- 详情见 [状态页](https://status.example.invalid/)',
    status: 'active',
    notify_mode: 'popup',
    targeting: {},
    created_at: ago(180),
    updated_at: ago(120),
    reads: new Map()
  },
  { id: 2, title: '新模型上线', content: '`claude-haiku-4-5` 已加入默认分组。', status: 'active', notify_mode: 'silent', targeting: {}, created_at: ago(3000), updated_at: ago(3000), reads: new Map([[1004, ago(2000)]]) },
  { id: 3, title: '计费规则草稿', content: '待定。', status: 'draft', notify_mode: 'silent', targeting: { any_of: [{ all_of: [{ type: 'balance', operator: 'lt', value: 1 }] }] }, created_at: ago(5000), updated_at: ago(5000), reads: new Map() }
]
let announcements = seedAnnouncements()
let nextAnnouncementId = 100

const publicView = ({ reads: _r, ...a }: StoredAnnouncement): Announcement => {
  void _r
  return a
}
const unixIso = (v: unknown): string | undefined => (typeof v === 'number' && v > 0 ? new Date(v * 1000).toISOString() : undefined)
function shownNow(a: StoredAnnouncement): boolean {
  const now = Date.now()
  return a.status === 'active' && (!a.starts_at || Date.parse(a.starts_at) <= now) && (!a.ends_at || Date.parse(a.ends_at) > now)
}

/* ---------------------------------------------------------------- audit log */

interface StoredAudit extends AuditLog {
  /** `extra` as the text on the wire (kept apart: numbers beyond 2^53 must survive). */
  extraText?: string
}
const auditRow = (id: number, minutes: number, actor: string, action: string, method: string, path: string, status_code: number, rest: Partial<StoredAudit> = {}): StoredAudit => ({
  id,
  created_at: ago(minutes),
  actor_user_id: actor === 'admin@gatex.dev' ? 1001 : 1002,
  actor_email: actor,
  actor_role: actor === 'admin@gatex.dev' ? 'admin' : 'user',
  auth_method: 'jwt',
  credential_masked: '',
  action,
  method,
  path,
  request_id: `req-${id}`,
  client_ip: '10.0.0.7',
  user_agent: 'Mozilla/5.0',
  status_code,
  latency_ms: 12 + id,
  ...rest
})
const seedAudit = (): StoredAudit[] => [
  auditRow(7, 5, 'admin@gatex.dev', 'gatex.usage_records.body.read', 'GET', '/api/v1/gatex/usage-records/:request_id/body', 200, {
    // 9007199254740993 is 2^53 + 1 and 1.10 keeps its zero: both are lost by JSON.parse.
    extraText: '{"request_id":"req-abc","usage_id":9007199254740993,"ratio":1.10,"part":"request"}'
  }),
  auditRow(6, 30, 'admin@gatex.dev', 'gatex.team.teams.create', 'POST', '/api/v1/gatex/team/teams', 200, { request_body: '{"name":"研发二部","parent_id":2}' }),
  auditRow(5, 60, 'rd-alice@gatex.dev', 'gatex.team.members.balance.create', 'POST', '/api/v1/gatex/team/members/:id/balance', 403),
  auditRow(4, 90, 'admin@gatex.dev', 'gatex.admin.members.mint.create', 'POST', '/api/v1/gatex/admin/members/:id/mint', 200),
  auditRow(3, 200, 'admin@gatex.dev', 'admin.proxies.batch_test.create', 'POST', '/api/v1/admin/proxies/batch-test', 500, { extraText: 'null' }), // "extra": null on the wire
  auditRow(2, 300, 'admin@gatex.dev', 'auth.login', 'POST', '/api/v1/auth/login', 200),
  auditRow(1, 400, 'rd-alice@gatex.dev', 'keys.create', 'POST', '/api/v1/keys', 200)
]
let audit = seedAudit()

/** Replace the audit log (e.g. an empty one). */
export function setMockAuditLogs(rows: AuditLog[]): void {
  audit = rows
}

/* ---------------------------------------------------------------- ops */

const requestErrors = (): OpsRequestError[] =>
  [502, 502, 429, 502, 500, 429].map((status_code, i) => ({
    id: 60 - i,
    created_at: ago(3 + i * 4),
    phase: 'upstream',
    type: status_code === 429 ? 'rate_limit_error' : 'api_error',
    error_owner: 'provider',
    status_code,
    platform: 'anthropic',
    model: 'claude-sonnet-4-5',
    request_id: `req-err-${60 - i}`,
    message: status_code === 429 ? 'rate limited by upstream' : 'upstream answered an error',
    user_email: i % 2 ? 'rd-bob@gatex.dev' : 'rd-alice@gatex.dev',
    account_name: 'anthropic-main',
    group_name: 'Claude 标准'
  }))

export function resetPlatformData(): void {
  plaza = defaultPlaza()
  announcements = seedAnnouncements()
  nextAnnouncementId = 100
  audit = seedAudit()
}

const POINTS: Record<string, number> = { '5m': 5, '30m': 30, '1h': 60, '6h': 72, '24h': 96 }

function days(from: string, to: string): string[] {
  const out: string[] = []
  const end = Date.parse(`${to}T00:00:00Z`)
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end && out.length < 400; t += 86400000) out.push(new Date(t).toISOString().slice(0, 10))
  return out
}

export function platformRoutes(ctx: PlatformCtx): Record<string, Handler> {
  const admin = (c: Req) => {
    if (!ctx.platform(c)) ctx.fail(403, 'FORBIDDEN', 'Admin access required')
  }
  const ops = (c: Req) => {
    admin(c)
    if (!mockFlags().ops_monitoring_enabled) ctx.fail(404, 'OPS_DISABLED', 'Ops monitoring is disabled')
  }
  const announcement = (c: Req): StoredAnnouncement => {
    const a = announcements.find((x) => x.id === idOf(c, 'announcements'))
    if (!a) ctx.fail(404, 'ANNOUNCEMENT_NOT_FOUND', 'announcement not found')
    return a
  }
  const fromBody = (raw: unknown): Omit<Announcement, 'id' | 'created_at' | 'updated_at'> => {
    const b = (raw ?? {}) as Partial<AnnouncementBody>
    if (!String(b.title ?? '').trim() || !String(b.content ?? '').trim()) ctx.fail(400, 'INVALID_REQUEST', 'Invalid request: title and content are required')
    return { title: String(b.title), content: String(b.content), status: b.status ?? 'draft', notify_mode: b.notify_mode ?? 'silent', targeting: b.targeting ?? {}, starts_at: unixIso(b.starts_at), ends_at: unixIso(b.ends_at) }
  }

  return {
    'GET /model-plaza': (c) => {
      ctx.nativeId(c)
      if (!mockFlags().model_plaza_enabled) ctx.fail(404, '', 'Model plaza is not enabled')
      return plaza
    },

    /* ---- dashboard ---- */
    'GET /admin/dashboard/stats': (c) => {
      admin(c)
      return {
        total_users: 42,
        today_new_users: 1,
        active_users: 9,
        stats_updated_at: ago(1),
        stats_stale: false,
        total_api_keys: 31,
        active_api_keys: 27,
        total_accounts: 6,
        normal_accounts: 4,
        error_accounts: 1,
        ratelimit_accounts: 1,
        overload_accounts: 0,
        total_requests: 182340,
        total_tokens: 912000000,
        total_cost: 2300.5,
        total_actual_cost: 2105.25,
        today_requests: 1840,
        today_tokens: 9120000,
        today_cost: 23.5,
        today_actual_cost: 21.0525,
        average_duration_ms: 2350,
        rpm: 12,
        tpm: 48000
      }
    },
    'GET /admin/dashboard/trend': (c) => {
      admin(c)
      const hourly = q(c).granularity === 'hour'
      const labels = days(String(q(c).start_date), String(q(c).end_date)).flatMap((d) => (hourly ? [`${d} 09:00`, `${d} 15:00`] : [d]))
      return {
        trend: labels.map((date, i) => ({ date, requests: 100 + i * 10, input_tokens: 4000 + i * 100, output_tokens: 1000 + i * 50, cache_creation_tokens: 0, cache_read_tokens: 0, total_tokens: 5000 + i * 150, cost: 1.2 + i * 0.1, actual_cost: 1 + i * 0.1 })),
        start_date: q(c).start_date,
        end_date: q(c).end_date,
        granularity: hourly ? 'hour' : 'day'
      }
    },
    'GET /admin/dashboard/models': (c) => {
      admin(c)
      return {
        models: [
          { model: 'claude-sonnet-4-5', requests: 900, total_tokens: 5400000, cost: 14, actual_cost: 12.5 },
          { model: 'gpt-5', requests: 700, total_tokens: 3000000, cost: 7, actual_cost: 6.5 },
          { model: 'claude-haiku-4-5', requests: 240, total_tokens: 720000, cost: 2.5, actual_cost: 2.0525 }
        ]
      }
    },
    'GET /admin/dashboard/groups': (c) => {
      admin(c)
      return {
        groups: [
          { group_id: 1, group_name: 'Claude 标准', requests: 1140, total_tokens: 6120000, cost: 16.5, actual_cost: 14.5525 },
          { group_id: 2, group_name: 'OpenAI 高峰', requests: 700, total_tokens: 3000000, cost: 7, actual_cost: 6.5 }
        ]
      }
    },
    'GET /admin/dashboard/users-ranking': (c) => {
      admin(c)
      const ranking = [
        { user_id: 1002, email: 'rd-alice@gatex.dev', username: 'Alice', actual_cost: 9.5, requests: 800, tokens: 4000000 },
        { user_id: 1004, email: 'rd-bob@gatex.dev', username: 'Bob', actual_cost: 7.25, requests: 640, tokens: 3100000 },
        { user_id: 1001, email: 'admin@gatex.dev', username: 'Admin', actual_cost: 4.3025, requests: 400, tokens: 2020000 },
        // An upstream user that is no GateX member row (made in the console): the resolve endpoint does not know it.
        { user_id: 9001, email: 'legacy@upstream.invalid', username: '', actual_cost: 1.5, requests: 30, tokens: 9000 }
      ]
      return { ranking: ranking.slice(0, Number(q(c).limit) || 12), total_actual_cost: 21.0525, total_requests: 1840, total_tokens: 9120000 }
    },

    /* ---- ops ---- */
    'GET /admin/ops/realtime-traffic': (c) => {
      ops(c)
      return { enabled: true, summary: { window: String(q(c).window ?? '1min'), start_time: ago(1), end_time: ago(0), platform: '', group_id: null, qps: { current: 1.5, peak: 4.25, avg: 1.2 }, tps: { current: 5200, peak: 9800, avg: 4100 } }, timestamp: ago(0) }
    },
    'GET /admin/ops/dashboard/snapshot-v2': (c) => {
      ops(c)
      const count = POINTS[String(q(c).time_range)] ?? 60
      const at = (i: number) => ago(count - i)
      return {
        generated_at: ago(0),
        overview: {
          request_count_total: 1200,
          success_count: 1191,
          error_count_total: 9,
          business_limited_count: 0,
          token_consumed: 5400000,
          sla: 0.9925,
          error_rate: 0.0075,
          upstream_error_rate: 0.005,
          qps: { current: 1.4, peak: 4, avg: 1.1 },
          tps: { current: 5000, peak: 9000, avg: 4000 },
          duration: { p50_ms: 1200, p90_ms: 3100, p95_ms: 4200, p99_ms: 9100, avg_ms: 1800, max_ms: 21000 },
          ttft: { p50_ms: 400, p95_ms: 900, p99_ms: 1500 }
        },
        throughput_trend: { bucket: '1m', points: Array.from({ length: count }, (_x, i) => ({ bucket_start: at(i), request_count: 20 + (i % 7), token_consumed: 90000, qps: 0.3 + (i % 7) * 0.1, tps: 1500 })) },
        error_trend: { bucket: '1m', points: Array.from({ length: count }, (_x, i) => ({ bucket_start: at(i), error_count_total: i % 9 === 0 ? 1 : 0, business_limited_count: 0, error_count_sla: 0, upstream_error_count_excl_429_529: 0, upstream_429_count: 0, upstream_529_count: 0 })) }
      }
    },
    'GET /admin/ops/dashboard/latency-histogram': (c) => {
      ops(c)
      return { start_time: ago(60), end_time: ago(0), platform: '', group_id: null, total_requests: 1200, buckets: [{ range: '0-1s', count: 420 }, { range: '1-2s', count: 510 }, { range: '2-5s', count: 200 }, { range: '5-10s', count: 60 }, { range: '10s+', count: 10 }] }
    },
    'GET /admin/ops/dashboard/error-distribution': (c) => {
      ops(c)
      const all = requestErrors()
      const codes = [...new Set(all.map((e) => e.status_code))]
      return { total: all.length, items: codes.map((status_code) => ({ status_code, total: all.filter((e) => e.status_code === status_code).length, sla: 0, business_limited: 0 })).sort((a, b) => b.total - a.total) }
    },
    'GET /admin/ops/alert-events': (c) => {
      ops(c)
      return [
        { id: 2, rule_id: 1, severity: 'critical', status: 'firing', title: '错误率过高', description: 'error rate above 5% for 5 minutes', metric_value: 7.5, threshold_value: 5, fired_at: ago(12), resolved_at: null, email_sent: false, created_at: ago(12) },
        { id: 1, rule_id: 2, severity: 'warning', status: 'resolved', title: 'P99 延迟升高', description: '', metric_value: 12000, threshold_value: 10000, fired_at: ago(400), resolved_at: ago(380), email_sent: true, created_at: ago(400) }
      ].slice(0, Number(q(c).limit) || 20)
    },
    'GET /admin/ops/request-errors': (c): PaginatedResponse<OpsRequestError> => {
      ops(c)
      const codes = String(q(c).status_codes ?? '').split(',').filter(Boolean).map(Number)
      return paged(c, requestErrors().filter((e) => codes.length === 0 || codes.includes(e.status_code)))
    },

    /* ---- announcements ---- */
    'GET /announcements': (c): UserAnnouncement[] => {
      const me = ctx.nativeId(c)
      return announcements.filter(shownNow).map((a) => ({ id: a.id, title: a.title, content: a.content, notify_mode: a.notify_mode, starts_at: a.starts_at, ends_at: a.ends_at, read_at: a.reads.get(me), created_at: a.created_at, updated_at: a.updated_at }))
    },
    'POST /announcements/:id/read': (c) => {
      const me = ctx.nativeId(c)
      const a = announcement(c)
      if (!a.reads.has(me)) a.reads.set(me, new Date().toISOString())
      return { message: 'ok' }
    },
    'GET /admin/announcements': (c): PaginatedResponse<Announcement> => {
      admin(c)
      const search = String(q(c).search ?? '').toLowerCase()
      const status = String(q(c).status ?? '')
      return paged(c, announcements.filter((a) => (!status || a.status === status) && (!search || a.title.toLowerCase().includes(search) || a.content.toLowerCase().includes(search))).map(publicView))
    },
    'POST /admin/announcements': (c, raw): Announcement => {
      admin(c)
      const now = new Date().toISOString()
      const a: StoredAnnouncement = { id: nextAnnouncementId++, ...fromBody(raw), created_at: now, updated_at: now, reads: new Map() }
      announcements = [a, ...announcements]
      return publicView(a)
    },
    'PUT /admin/announcements/:id': (c, raw): Announcement => {
      admin(c)
      const a = announcement(c)
      Object.assign(a, fromBody(raw), { updated_at: new Date().toISOString() })
      return publicView(a)
    },
    'DELETE /admin/announcements/:id': (c) => {
      admin(c)
      const a = announcement(c)
      announcements = announcements.filter((x) => x !== a)
      return { message: 'Announcement deleted successfully' }
    },
    'GET /admin/announcements/:id/read-status': (c): PaginatedResponse<AnnouncementReadRow> => {
      admin(c)
      const a = announcement(c)
      const rows = people.flatMap((p) => p.members.map((m) => ({ user_id: 1000 + m.member_id, email: p.email, username: p.display_name, balance: 0, eligible: true, read_at: a.reads.get(1000 + m.member_id) })))
      return paged(c, rows)
    },

    /* ---- audit log ---- */
    'GET /admin/audit-logs': (c): PaginatedResponse<AuditLog> => {
      admin(c)
      const p = q(c)
      const text = (k: string) => String(p[k] ?? '').toLowerCase()
      const from = p.start_time ? Date.parse(String(p.start_time)) : -Infinity
      const to = p.end_time ? Date.parse(String(p.end_time)) : Infinity
      const rows = audit.filter((r) => {
        const at = Date.parse(r.created_at)
        if (at < from || at >= to) return false
        if (p.action && r.action !== p.action) return false
        if (p.method && r.method !== p.method) return false
        if (p.client_ip && r.client_ip !== p.client_ip) return false
        if (p.actor_email && !r.actor_email.toLowerCase().includes(text('actor_email'))) return false
        if (p.success === 'true' && r.status_code >= 400) return false
        if (p.success === 'false' && r.status_code < 400) return false
        if (p.q && ![r.path, r.action, r.actor_email].some((v) => v.toLowerCase().includes(text('q')))) return false
        return true
      })
      // The list carries neither the request body nor `extra`.
      return paged(c, rows.map(({ request_body: _b, extraText: _e, extra: _x, ...row }: StoredAudit) => (void _b, void _e, void _x, row)))
    },
    'GET /admin/audit-logs/:id': (c) => {
      admin(c)
      const row = audit.find((r) => r.id === idOf(c, 'audit-logs')) as StoredAudit | undefined
      if (!row) ctx.fail(404, 'AUDIT_LOG_NOT_FOUND', 'audit log not found')
      const { extraText, ...rest } = row
      const data = JSON.stringify(rest)
      // Written as text so `extra` reaches the client byte for byte, as from a real server.
      return new MockText(`{"code":0,"message":"success","data":${extraText ? `${data.slice(0, -1)},"extra":${extraText}}` : data}}`)
    }
  }
}

/**
 * Mock of the usage reads beyond a member's own list:
 *  - team records, trend and model split (backend/internal/gatex/httpapi/handlers_usage.go, usage/records.go, trend.go);
 *  - the stored request / response of a record (handlers_reqlog.go, usage/body.go);
 *  - upstream's platform-wide admin usage log (handler/admin/usage_handler.go) with its user / key / account lookups.
 *
 * Every member row has the 57 generated records of usageRecordsData.ts; record id = member id * 1000 + n (n from 1).
 * What the body endpoint answers depends on n - 1 = i (see `bodyOf`):
 *   i % 4 === 3 (WebSocket rows)  404 GATEX_REQUEST_LOG_NO_DETAIL
 *   i % 10 === 9                   404 GATEX_REQUEST_LOG_NOT_RECORDED
 *   i === 8                        JSON, request truncated
 *   i === 10                       OpenAI chat stream with two interleaved choices (n = 2)
 *   i === 12                       a JSON response a parser cannot round-trip (LOSSY_JSON)
 *   i === 17                       a streaming request answered with a JSON error (429, application/json)
 *   i === 18                       an OpenAI chat stream without a Content-Type, lines ended by bare CR
 *   i === 13                       Anthropic stream, response truncated, with a tail
 *   i === 14                       a stream in no known event format
 *   i === 16                       body omitted (multipart)
 *   other sync rows                JSON request and response
 *   other stream rows              SSE: gpt-4o = OpenAI chat, claude = Anthropic messages, gemini = OpenAI responses
 * Every request body carries `<img src=x onerror=...>` in the user message, so a view that rendered HTML would show it.
 */
import type { PaginatedResponse } from '../types'
import type { AdminUsageRecord, PlatformUsagePage, PlatformUsageRecordRaw, RequestBody, TeamUsagePage, TeamUsageRecordRaw, UsageRecord, UsageStats } from '../usageRecords'
import type { ModelUsage, TeamModels, TeamTrend, TrendBucket, UsageTotals } from '../team'
import { mockAllUsageMembers, mockScopePath, mockUsageMember, mockUsageScope, type MockUsageMember, type TeamActor } from './teamData'
import { mockRecordsOf } from './usageRecordsData'
import { keysOf } from './userData'

export interface TeamUsageCtx {
  actor: (c: Req) => TeamActor
  fail: (status: number, reason: string, message: string, headers?: Record<string, string>) => never
}
interface Req {
  url?: string
  headers: unknown
  params?: unknown
}
type Handler = (config: Req, body: unknown) => unknown

const DAY = 86400000
const HOUR = 3600000

let requestLog = { enabled: true, teamAdminRead: true }

/** The request log switches: `gatex.request_log.enabled` and `.team_admin_read` (both on by default in the mock). */
export function setMockRequestLog(patch: Partial<typeof requestLog>): void {
  requestLog = { ...requestLog, ...patch }
}
export function resetTeamUsageData(): void {
  requestLog = { enabled: true, teamAdminRead: true }
}
/** `request_log` of GET /gatex/team/context for an actor. */
export const mockRequestLogCaps = (a: { platform: boolean; role: string }) => ({
  enabled: requestLog.enabled,
  can_read_team: a.platform || (a.role === 'team_admin' && requestLog.teamAdminRead)
})

const q = (c: Req) => (c.params ?? {}) as Record<string, string | number | boolean | undefined>
const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v))
const truthy = (v: unknown): boolean => ['1', 'true'].includes(str(v))
const idIn = (c: Req, after: string): number => Number(new RegExp(`/${after}/(\\d+)`).exec(String(c.url))?.[1])

const ACCOUNTS = [
  { id: 1, name: 'openai-main' },
  { id: 2, name: 'anthropic-pool' }
]

/** The team shape of a generated record. */
function teamRow(r: UsageRecord, m: MockUsageMember): TeamUsageRecordRaw {
  return {
    id: r.id,
    request_id: r.request_id,
    created_at: r.created_at,
    model: r.model,
    service_tier: r.service_tier ?? null,
    inbound_endpoint: r.inbound_endpoint ?? null,
    group_id: r.group_id,
    group_name: r.group_id === null ? '' : `group-${r.group_id}`,
    api_key_id: r.api_key_id,
    api_key_name: r.api_key?.name ?? '',
    input_tokens: r.input_tokens,
    output_tokens: r.output_tokens,
    cache_creation_tokens: r.cache_creation_tokens,
    cache_read_tokens: r.cache_read_tokens,
    total_tokens: r.input_tokens + r.output_tokens + r.cache_creation_tokens + r.cache_read_tokens,
    input_cost: r.input_cost,
    output_cost: r.output_cost,
    cache_creation_cost: r.cache_creation_cost,
    cache_read_cost: r.cache_read_cost,
    total_cost: r.total_cost,
    actual_cost: r.actual_cost,
    rate_multiplier: r.rate_multiplier,
    billing_type: r.billing_type,
    billing_mode: r.billing_mode ?? null,
    request_type: r.request_type,
    stream: r.stream,
    openai_ws_mode: r.request_type === 'ws_v2',
    duration_ms: r.duration_ms,
    first_token_ms: r.first_token_ms,
    ip_address: r.ip_address ?? null,
    user_agent: r.user_agent ?? null,
    member_id: m.member_id,
    member_email: m.email,
    member_display_name: m.display_name,
    member_status: m.status,
    team_id: m.team.id,
    team_code: m.team.code,
    team_name: m.team.name
  }
}

/** Per model family: the group the key routes to, the accounts that serve it, the upstream path and the dated names upstream answers with. */
const FAMILY: Record<string, { group: { id: number; name: string }; accounts: Array<{ id: number; name: string }>; endpoint: string; dated: string }> = {
  claude: { group: { id: 1, name: 'Claude 标准' }, accounts: [{ id: 2, name: 'anthropic-pool' }, { id: 5, name: 'claude-max-oauth' }], endpoint: '/v1/messages', dated: 'claude-sonnet-4-20250514' },
  gpt: { group: { id: 2, name: 'OpenAI 标准' }, accounts: [{ id: 1, name: 'openai-main' }, { id: 6, name: 'openai-limited' }], endpoint: '/v1/responses', dated: 'gpt-4o-2024-11-20' },
  gemini: { group: { id: 3, name: 'Gemini 实验' }, accounts: [{ id: 3, name: 'gemini-labs' }], endpoint: '/v1beta/models/gemini-2.5-pro:streamGenerateContent', dated: 'gemini-2.5-pro-preview-06-05' }
}

/** A service account of upstream that no member row stands for: its calls have no person or team. */
const STRAY = { seed: 1, userId: 7001, email: 'svc-batch@upstream.invalid' }
const STRAY_MEMBER: MockUsageMember = { member_id: 0, native_user_id: STRAY.userId, email: '', display_name: '', status: '', team: { id: 0, code: '', name: '', path: '' }, upstreamAdmin: false }

/** The platform shape of a team row (usage.PlatformRecord). */
function platformRow(raw: TeamUsageRecordRaw, r: UsageRecord, i: number, userId: number, userEmail: string, memberId: number): PlatformUsageRecordRaw {
  const fam = FAMILY[r.model.split('-')[0]] ?? FAMILY.gpt
  const account = fam.accounts[(i + memberId) % fam.accounts.length]
  // Old rows carry no upstream model; some calls were mapped to a dated model. Upstream's mismatch flag compares the
  // model sent with the one the upstream answered with (service.upstreamModelMismatch): a few answers name another.
  const upstream = i % 9 === 8 ? null : i % 4 === 1 ? fam.dated : r.model
  const response = upstream === null ? null : i % 6 === 3 ? `${upstream}-fallback` : upstream
  const mode = i % 11 === 5 ? 'per_request' : i % 13 === 7 ? 'image' : 'token'
  const ip = memberId ? `10.${20 + (memberId % 5)}.${memberId}.${10 + (i % 3)}` : i % 2 ? '2001:db8::17' : '198.51.100.24'
  // A member without seeded keys calls through a default key (upstream rows always name one).
  const key = raw.api_key_name ? {} : { api_key_id: 9800 + memberId, api_key_name: '默认密钥' }
  // People call with different prompt sizes: the generated counts (the same per index for everyone) are scaled per row.
  const f = 1 + ((memberId * 7 + i) % 5) * 0.35
  const n = (x: number) => Math.round(x * f)
  const c = (x: number) => Number((x * f).toFixed(6))
  const sized = {
    input_tokens: n(raw.input_tokens),
    output_tokens: n(raw.output_tokens),
    cache_creation_tokens: n(raw.cache_creation_tokens),
    cache_read_tokens: n(raw.cache_read_tokens),
    total_tokens: n(raw.input_tokens) + n(raw.output_tokens) + n(raw.cache_creation_tokens) + n(raw.cache_read_tokens),
    input_cost: c(raw.input_cost),
    output_cost: c(raw.output_cost),
    cache_creation_cost: c(raw.cache_creation_cost),
    cache_read_cost: c(raw.cache_read_cost),
    total_cost: c(raw.total_cost),
    actual_cost: c(raw.actual_cost),
    duration_ms: raw.duration_ms === null ? null : n(raw.duration_ms),
    // ...and not all at the same instant: each row moves back by up to three hours, to the second
    created_at: new Date(Date.parse(raw.created_at) - (((memberId * 37 + i * 11) % 170) * 60 + ((memberId * 13 + i * 7) % 60)) * 1000).toISOString()
  }
  return {
    ...raw,
    ...key,
    ...sized,
    group_id: fam.group.id,
    group_name: fam.group.name,
    billing_mode: mode,
    first_token_ms: r.request_type === 'sync' || raw.first_token_ms === null ? null : Math.round(raw.first_token_ms * (1 + ((memberId * 3 + i) % 4) * 0.4)),
    ip_address: ip,
    user_agent: i % 4 === 0 ? 'claude-cli/2.1.3 (external, cli)' : i % 4 === 1 ? 'OpenAI/Python 1.82.0' : 'codex_cli_rs/0.45.0',
    user_id: userId,
    user_email: userEmail,
    account_id: i % 17 === 16 ? null : account.id,
    account_name: i % 17 === 16 ? '' : account.name,
    upstream_model: upstream,
    upstream_endpoint: fam.endpoint,
    reasoning_effort: r.reasoning_effort ?? null,
    image_count: mode === 'image' ? 2 : 0,
    upstream_response_model: response,
    upstream_model_mismatch: upstream === null ? null : response !== upstream
  }
}

/** usage.streamExpr: WebSocket rows count as streams. */
const effectiveStream = (r: { stream: boolean; request_type: string }) => r.stream || r.request_type === 'ws_v2'

const dayStart = (s: string): number => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : /^\d{4}-\d{2}-\d{2}T/.test(s) ? Date.parse(s) : NaN)

/** `d<micros>.<id>` / `a…`: the position after a row, bound to its sort order (usage.cursor). */
const encodeCursor = (asc: boolean, at: number, id: number) => btoa(`${asc ? 'a' : 'd'}${at * 1000}.${id}`)
function decodeCursor(raw: string, asc: boolean): { at: number; id: number } | null {
  let text: string
  try {
    text = atob(raw)
  } catch {
    return null
  }
  const m = /^([ad])(\d+)\.(\d+)$/.exec(text)
  if (!m || (m[1] === 'a') !== asc) return null
  return { at: Number(m[2]) / 1000, id: Number(m[3]) }
}

/** A response a JSON parser cannot round-trip: a 20-digit integer, a repeated key, `1.0`, an overflowing exponent. */
export const LOSSY_JSON = '{"seed":12345678901234567890,"a":1,"a":2,"t":1.0,"x":1e400}'

/** The stored document of record `id` (see the table at the top). */
function bodyOf(r: UsageRecord, fail: TeamUsageCtx['fail']): RequestBody {
  const i = (r.id - 1) % 1000
  if (r.request_type === 'ws_v2') fail(404, 'GATEX_REQUEST_LOG_NO_DETAIL', 'this kind of request has no stored detail')
  if (i % 10 === 9) fail(404, 'GATEX_REQUEST_LOG_NOT_RECORDED', 'no detail was recorded for this request')
  const stream = r.stream
  const request = JSON.stringify({ model: r.model, stream, messages: [{ role: 'user', content: `你好 <img src=x onerror=alert(1)> #${i}` }] })
  const base: RequestBody = {
    request_id: r.request_id,
    started_at: new Date(Date.parse(r.created_at) - (r.duration_ms ?? 0)).toISOString(),
    completed_at: r.created_at,
    duration_ms: r.duration_ms ?? 0,
    method: 'POST',
    path: '/v1/chat/completions',
    path_truncated: false,
    status: 200,
    stream,
    client_aborted: false,
    // As the server stores them: an allowlist with lower-case names, never a credential.
    req_headers: { accept: '*/*', 'content-type': 'application/json', 'user-agent': 'mock-client/1.0' },
    resp_headers: { 'content-type': stream ? 'text/event-stream' : 'application/json', 'x-request-id': r.request_id },
    req_content_type: 'application/json',
    req_bytes: request.length,
    req_body: request,
    req_truncated: false,
    resp_bytes: 0,
    resp_body: '',
    resp_truncated: false,
    resp_tail: '',
    body_omitted_reason: ''
  }
  const done = (resp: string, more: Partial<RequestBody> = {}): RequestBody => ({ ...base, resp_body: resp, resp_bytes: resp.length, ...more })
  if (i === 16) return { ...base, req_body: '', req_bytes: 5 * 1024 * 1024, req_content_type: 'multipart/form-data', body_omitted_reason: 'multipart' }
  if (i === 12) return done(LOSSY_JSON)
  if (i === 17) return done(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }), { status: 429, resp_headers: { 'content-type': 'application/json' } })
  if (i === 18) {
    const one = (content: string) => `data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content } }] })}`
    return done(`${[one('没有'), one('类型头'), 'data: [DONE]'].join('\r\r')}\r\r`, { resp_headers: {} })
  }
  if (i === 10) {
    const one = (index: number, content: string) => `data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index, delta: { content } }] })}`
    return done(`${[one(1, '第二个'), one(0, '第一个'), one(1, '回答'), one(0, '回答'), 'data: [DONE]'].join('\n\n')}\n\n`)
  }
  if (!stream) {
    const resp = JSON.stringify({ id: `chatcmpl-${r.id}`, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: `回答 #${i} <b>不是标签</b>` }, finish_reason: 'stop' }], usage: { prompt_tokens: r.input_tokens, completion_tokens: r.output_tokens } })
    if (i === 8) return done(resp, { req_body: request.slice(0, 40), req_truncated: true, req_bytes: 262144 + 1234 })
    return done(resp)
  }
  const parts = ['你好', '，', `世界 #${i}`]
  if (i === 14) return done('data: hello\n\ndata: world\n\n')
  if (r.model.startsWith('claude')) {
    const events = [
      `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: `msg_${r.id}`, role: 'assistant', model: r.model } })}`,
      `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}`,
      ...parts.map((text) => `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}`),
      `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}`,
      `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}`
    ]
    const full = `${events.join('\n\n')}\n\n`
    if (i === 13) {
      // Cut in the middle of the third delta: the head ends with an unreadable event, the tail is the stream's end.
      const cut = full.indexOf(parts[2]) - 30
      return done(full.slice(0, cut), { resp_truncated: true, resp_bytes: 1024 * 1024 + 4096, resp_tail: `${events.slice(-2).join('\n\n')}\n\n` })
    }
    return done(full)
  }
  if (r.model.startsWith('gemini')) {
    const events = [
      `event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: `resp_${r.id}` } })}`,
      ...parts.map((delta) => `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', output_index: 0, delta })}`),
      `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: `resp_${r.id}`, status: 'completed' } })}`
    ]
    return done(`${events.join('\n\n')}\n\n`)
  }
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => `data: ${JSON.stringify({ id: `chatcmpl-${r.id}`, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}`
  return done(`${[chunk({ role: 'assistant' }), ...parts.map((content) => chunk({ content })), chunk({}, 'stop'), 'data: [DONE]'].join('\n\n')}\n\n`)
}

export function teamUsageRoutes(ctx: TeamUsageCtx): Record<string, Handler> {
  const fail = ctx.fail
  const bad = (m: string): never => fail(400, 'GATEX_INVALID_REQUEST', m)

  /** RequireTeamAdmin. */
  const admin = (c: Req): TeamActor => {
    const a = ctx.actor(c)
    if (!a.platform && a.role !== 'team_admin') fail(403, 'GATEX_NOT_TEAM_ADMIN', 'team administrator required')
    return a
  }
  const scoped = (c: Req): { a: TeamActor; rows: MockUsageMember[] } => {
    const a = admin(c)
    const rows = mockUsageScope(a, idIn(c, 'teams'), truthy(q(c).subtree))
    if (!rows) fail(404, 'GATEX_NOT_FOUND', 'not found')
    return { a, rows: rows as MockUsageMember[] }
  }
  /** usageRange (handlers_usage.go): start and end go together; a date-only end includes that day. */
  const range = (c: Req, required: boolean): { start: number; end: number } => {
    const p = q(c)
    const rs = str(p.start)
    const re = str(p.end)
    if (!rs && !re) {
      if (required) bad('start and end are required')
      return { start: Date.now() - 30 * DAY, end: Date.now() }
    }
    if (!rs || !re) bad('start and end go together')
    const start = dayStart(rs)
    let end = dayStart(re)
    if (Number.isNaN(start)) bad('invalid start')
    if (Number.isNaN(end)) bad('invalid end')
    if (/^\d{4}-\d{2}-\d{2}$/.test(re)) end += DAY
    if (end <= start) fail(400, 'GATEX_INVALID_RANGE', 'end must be after start')
    if (end - start > 93 * DAY) fail(400, 'GATEX_RANGE_TOO_LARGE', 'the time range exceeds 93 days')
    return { start, end }
  }

  /** The record and its member row, or nothing. */
  const find = (id: number): { r: UsageRecord; m: MockUsageMember } | null => {
    const m = mockUsageMember(Math.floor((id - 1) / 1000))
    const r = m ? mockRecordsOf(m.member_id).find((x) => x.id === id) : undefined
    return m && r ? { r, m } : null
  }
  /** usage.Record's scope rule: a member row under the actor's scope, and no upstream-admin row for a team admin. */
  const visible = (a: TeamActor, m: MockUsageMember): boolean => m.team.path.startsWith(mockScopePath(a)) && (a.platform || !m.upstreamAdmin)

  /** Totals of a member set over a range, scaled like GET /teams/:id/usage so the three reads agree in shape. */
  const totalsOf = (rows: MockUsageMember[], start: number, end: number): UsageTotals => {
    const out: UsageTotals = { requests: 0, input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0, total_tokens: 0, cost: 0 }
    for (const m of rows) {
      for (const r of mockRecordsOf(m.member_id)) {
        const at = Date.parse(r.created_at)
        if (at < start || at >= end) continue
        out.requests++
        out.input_tokens += r.input_tokens
        out.output_tokens += r.output_tokens
        out.cache_creation_tokens += r.cache_creation_tokens
        out.cache_read_tokens += r.cache_read_tokens
        out.total_tokens += r.input_tokens + r.output_tokens + r.cache_creation_tokens + r.cache_read_tokens
        out.cost += r.actual_cost
      }
    }
    out.cost = Number(out.cost.toFixed(6))
    return out
  }

  /** Every record of the platform with what only the admin log carries. */
  const adminRows = (): AdminUsageRecord[] =>
    mockAllUsageMembers().flatMap((m) =>
      mockRecordsOf(m.member_id).map((r, i) => ({
        ...r,
        user_id: m.native_user_id,
        account_id: ACCOUNTS[i % 2].id,
        user: { id: m.native_user_id, email: `${m.team.code}-${m.email}` },
        account: ACCOUNTS[i % 2],
        upstream_model: i % 2 === 0 ? `${r.model}-2026-01` : null
      }))
    )
  const platform = (c: Req): void => {
    if (!ctx.actor(c).platform) fail(403, 'FORBIDDEN', 'Admin access required')
  }

  /**
   * Every record of the platform as GET /gatex/admin/usage-records answers it: the member rows, plus a service
   * account upstream knows and no member row stands for (member_id 0). Accounts, groups, upstream models and
   * client addresses follow the model, so the filters have something to tell apart.
   */
  const platformRows = (): PlatformUsageRecordRaw[] => {
    const members = mockAllUsageMembers().flatMap((m) =>
      mockRecordsOf(m.member_id).map((r, i) => platformRow(teamRow(r, m), r, i, m.native_user_id, `${m.team.code}-${m.email}`, m.member_id))
    )
    const strays = mockRecordsOf(STRAY.seed)
      .slice(0, 12)
      .map((r, i) => {
        const raw = teamRow({ ...r, id: 900000 + i + 1, request_id: `req_svc_${String(i + 1).padStart(4, '0')}`, api_key: null, api_key_id: 9900 + (i % 2) }, STRAY_MEMBER)
        return platformRow({ ...raw, member_id: 0, member_email: '', member_display_name: '', member_status: '', team_id: 0, team_code: '', team_name: '' }, r, i, STRAY.userId, STRAY.email, 0)
      })
    return [...members, ...strays]
  }
  /** The stored flag, as the server's `IS TRUE` / `IS FALSE` reads it: a row without one matches neither. */
  const mismatchIs = (r: PlatformUsageRecordRaw, want: boolean): boolean => r.upstream_model_mismatch === want
  const tokensOf = (r: PlatformUsageRecordRaw): number => r.input_tokens + r.output_tokens + r.cache_creation_tokens + r.cache_read_tokens
  const adminFilter = (c: Req): AdminUsageRecord[] => {
    const p = q(c)
    const from = str(p.start_date)
    const to = str(p.end_date)
    return adminRows().filter((r) => {
      const day = r.created_at.slice(0, 10)
      if ((from && day < from) || (to && day > to)) return false
      if (p.user_id !== undefined && r.user_id !== Number(p.user_id)) return false
      if (p.api_key_id !== undefined && r.api_key_id !== Number(p.api_key_id)) return false
      if (p.account_id !== undefined && r.account_id !== Number(p.account_id)) return false
      if (p.model && r.model !== p.model) return false
      if (p.request_id && r.request_id !== p.request_id) return false
      if (p.stream !== undefined && effectiveStream(r) !== truthy(p.stream)) return false
      if (p.billing_type !== undefined && r.billing_type !== Number(p.billing_type)) return false
      return true
    })
  }

  return {
    'GET /gatex/team/teams/:id/usage-records': (c): TeamUsagePage => {
      const { rows: scope } = scoped(c)
      const p = q(c)
      const { start, end } = range(c, true)
      const asc = str(p.sort_order) === 'asc'
      if (!['', 'asc', 'desc'].includes(str(p.sort_order))) bad('invalid sort_order')
      for (const k of ['member_id', 'api_key_id', 'group_id', 'page_size'] as const) {
        if (p[k] !== undefined && !/^[1-9]\d*$/.test(str(p[k]))) bad(`invalid ${k}`)
      }
      if (p.stream !== undefined && !['0', '1', 'true', 'false'].includes(str(p.stream))) bad('invalid stream')
      const size = Math.min(p.page_size ? Number(p.page_size) : 20, 100)
      const cur = p.cursor ? decodeCursor(str(p.cursor), asc) : null
      if (p.cursor && !cur) fail(400, 'GATEX_INVALID_CURSOR', 'invalid cursor')

      const members = p.member_id ? scope.filter((m) => m.member_id === Number(p.member_id)) : scope
      let rows = members.flatMap((m) => mockRecordsOf(m.member_id).map((r) => teamRow(r, m)))
      rows = rows.filter((r) => {
        const at = Date.parse(r.created_at)
        if (at < start || at >= end) return false
        if (p.api_key_id && r.api_key_id !== Number(p.api_key_id)) return false
        if (p.group_id && r.group_id !== Number(p.group_id)) return false
        if (p.model && r.model !== str(p.model).trim()) return false
        if (p.request_id && r.request_id !== str(p.request_id).trim()) return false
        if (p.stream !== undefined && effectiveStream(r) !== truthy(p.stream)) return false
        if (p.billing_type !== undefined && r.billing_type !== Number(p.billing_type)) return false
        return true
      })
      // Newest first, ties by id (the keyset order); `asc` reverses both.
      rows.sort((x, y) => (Date.parse(y.created_at) - Date.parse(x.created_at) || y.id - x.id) * (asc ? -1 : 1))
      const total = rows.length
      if (cur) {
        rows = rows.filter((r) => {
          const at = Date.parse(r.created_at)
          return asc ? at > cur.at || (at === cur.at && r.id > cur.id) : at < cur.at || (at === cur.at && r.id < cur.id)
        })
      }
      const page = rows.slice(0, size)
      const more = rows.length > size
      const last = page[page.length - 1]
      return {
        items: page,
        next_cursor: more && last ? encodeCursor(asc, Date.parse(last.created_at), last.id) : '',
        has_more: more,
        page_size: size,
        ...(truthy(p.with_total) ? { total } : {})
      }
    },
    'GET /gatex/team/usage-records/:id': (c): TeamUsageRecordRaw => {
      const a = admin(c)
      const found = find(idIn(c, 'usage-records'))
      if (!found || !visible(a, found.m)) fail(404, 'GATEX_NOT_FOUND', 'not found')
      const { r, m } = found as { r: UsageRecord; m: MockUsageMember }
      return teamRow(r, m)
    },
    /** Open to every team identity; who may read which body is decided per record (usage.RecordBody). */
    'GET /gatex/team/usage-records/:id/body': (c): RequestBody => {
      const a = ctx.actor(c)
      if (!requestLog.enabled) fail(404, 'GATEX_REQUEST_LOG_DISABLED', 'the request log is not enabled')
      const found = find(idIn(c, 'usage-records'))
      if (!found) fail(404, 'GATEX_NOT_FOUND', 'not found')
      const { r, m } = found as { r: UsageRecord; m: MockUsageMember }
      const own = m.member_id === a.memberId
      const asTeamAdmin = a.role === 'team_admin' && requestLog.teamAdminRead && visible({ ...a, platform: false }, m)
      if (!a.platform && !own && !asTeamAdmin) fail(404, 'GATEX_NOT_FOUND', 'not found')
      return bodyOf(r, fail)
    },
    'GET /gatex/team/teams/:id/usage/trend': (c): TeamTrend => {
      const { rows } = scoped(c)
      const p = q(c)
      const raw = str(p.granularity) || 'day'
      if (raw !== 'day' && raw !== 'hour') bad('invalid granularity')
      const gran = raw === 'hour' ? 'hour' : 'day'
      const { start, end } = range(c, false)
      if (gran === 'hour' && end - start > 7 * DAY) fail(400, 'GATEX_HOURLY_RANGE_TOO_LARGE', 'hourly buckets are limited to a range of 7 days')
      const step = gran === 'hour' ? HOUR : DAY
      const buckets: TrendBucket[] = []
      for (let at = Math.floor(start / step) * step; at < end; at += step) {
        buckets.push({ start: new Date(at).toISOString(), ...totalsOf(rows, Math.max(at, start), Math.min(at + step, end)) })
      }
      return { granularity: gran, timezone: str(p.timezone) || 'UTC', start: new Date(start).toISOString(), end: new Date(end).toISOString(), buckets, totals: totalsOf(rows, start, end) }
    },
    'GET /gatex/team/teams/:id/usage/models': (c): TeamModels => {
      const { rows } = scoped(c)
      const { start, end } = range(c, false)
      const by = new Map<string, ModelUsage>()
      for (const m of rows) {
        for (const r of mockRecordsOf(m.member_id)) {
          const at = Date.parse(r.created_at)
          if (at < start || at >= end) continue
          const x = by.get(r.model) ?? { model: r.model, requests: 0, input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0, total_tokens: 0, cost: 0 }
          x.requests++
          x.input_tokens += r.input_tokens
          x.output_tokens += r.output_tokens
          x.cache_creation_tokens += r.cache_creation_tokens
          x.cache_read_tokens += r.cache_read_tokens
          x.total_tokens += r.input_tokens + r.output_tokens + r.cache_creation_tokens + r.cache_read_tokens
          x.cost = Number((x.cost + r.actual_cost).toFixed(6))
          by.set(r.model, x)
        }
      }
      return { start: new Date(start).toISOString(), end: new Date(end).toISOString(), models: [...by.values()].sort((x, y) => y.cost - x.cost), totals: totalsOf(rows, start, end) }
    },

    /** handlers_usage.go adminUsageRecords: the platform records, keyset cursor, platform administrator only. */
    'GET /gatex/admin/usage-records': (c): PlatformUsagePage => {
      const a = ctx.actor(c)
      if (!a.platform) fail(403, 'GATEX_FORBIDDEN', 'platform administrator required')
      const p = q(c)
      const { start, end } = range(c, true)
      const asc = str(p.sort_order) === 'asc'
      if (!['', 'asc', 'desc'].includes(str(p.sort_order))) bad('invalid sort_order')
      for (const k of ['team_id', 'user_id', 'api_key_id', 'account_id', 'group_id', 'page_size', 'billing_type'] as const) {
        if (p[k] !== undefined && !/^\d+$/.test(str(p[k]))) bad(`invalid ${k}`)
      }
      const bounds = ['duration', 'first_token', 'tokens'].map((n) => {
        const lo = p[`${n}_min`] === undefined ? null : Number(p[`${n}_min`])
        const hi = p[`${n}_max`] === undefined ? null : Number(p[`${n}_max`])
        if ((lo !== null && !(lo >= 0)) || (hi !== null && !(hi >= 0)) || (lo !== null && hi !== null && lo > hi)) bad(`invalid ${n} range`)
        return { n, lo, hi }
      })
      if (p.request_type !== undefined && !['unknown', 'sync', 'stream', 'ws_v2', 'cyber', 'live'].includes(str(p.request_type))) bad('invalid request_type')
      if (p.billing_mode !== undefined && !['token', 'per_request', 'image', 'video'].includes(str(p.billing_mode))) bad('invalid filter')
      const ip = str(p.client_ip).trim()
      if (ip && !/^(\d{1,3}(\.\d{1,3}){3}|[0-9a-fA-F:]+:[0-9a-fA-F:.]*)$/.test(ip)) bad('invalid client_ip')
      const size = Math.min(p.page_size ? Number(p.page_size) || 20 : 20, 100)
      const cur = p.cursor ? decodeCursor(str(p.cursor), asc) : null
      if (p.cursor && !cur) fail(400, 'GATEX_INVALID_CURSOR', 'invalid cursor')

      let members: Set<number> | null = null
      if (p.team_id !== undefined) {
        const scope = mockUsageScope(a, Number(p.team_id), truthy(p.subtree))
        if (!scope) fail(404, 'GATEX_NOT_FOUND', 'not found')
        members = new Set((scope as MockUsageMember[]).map((m) => m.member_id))
      }
      const value = { duration: (r: PlatformUsageRecordRaw) => r.duration_ms, first_token: (r: PlatformUsageRecordRaw) => r.first_token_ms, tokens: tokensOf } as Record<string, (r: PlatformUsageRecordRaw) => number | null>
      let rows = platformRows().filter((r) => {
        const at = Date.parse(r.created_at)
        if (at < start || at >= end) return false
        if (members && !members.has(r.member_id)) return false
        if (p.user_id !== undefined && r.user_id !== Number(p.user_id)) return false
        if (p.api_key_id !== undefined && r.api_key_id !== Number(p.api_key_id)) return false
        if (p.account_id !== undefined && r.account_id !== Number(p.account_id)) return false
        if (p.group_id !== undefined && r.group_id !== Number(p.group_id)) return false
        if (p.model && r.model !== str(p.model).trim()) return false
        if (p.request_id && r.request_id !== str(p.request_id).trim()) return false
        if (ip && r.ip_address !== ip) return false
        if (p.request_type !== undefined && r.request_type !== str(p.request_type)) return false
        if (p.billing_type !== undefined && r.billing_type !== Number(p.billing_type)) return false
        if (p.billing_mode !== undefined && (r.billing_mode || 'token') !== str(p.billing_mode)) return false
        if (p.upstream_model_mismatch !== undefined && !mismatchIs(r, truthy(p.upstream_model_mismatch))) return false
        for (const b of bounds) {
          if (b.lo === null && b.hi === null) continue
          const v = value[b.n](r)
          if (v === null || (b.lo !== null && v < b.lo) || (b.hi !== null && v > b.hi)) return false
        }
        return true
      })
      rows.sort((x, y) => (Date.parse(y.created_at) - Date.parse(x.created_at) || y.id - x.id) * (asc ? -1 : 1))
      const total = rows.length
      if (cur) {
        rows = rows.filter((r) => {
          const at = Date.parse(r.created_at)
          return asc ? at > cur.at || (at === cur.at && r.id > cur.id) : at < cur.at || (at === cur.at && r.id < cur.id)
        })
      }
      const page = rows.slice(0, size)
      const more = rows.length > size
      const last = page[page.length - 1]
      return {
        items: page,
        next_cursor: more && last ? encodeCursor(asc, Date.parse(last.created_at), last.id) : '',
        has_more: more,
        page_size: size,
        ...(truthy(p.with_total) ? { total } : {})
      }
    },

    'GET /admin/usage': (c): PaginatedResponse<AdminUsageRecord> => {
      platform(c)
      const p = q(c)
      const rows = adminFilter(c).sort((x, y) => (Date.parse(y.created_at) - Date.parse(x.created_at) || y.id - x.id) * (str(p.sort_order) === 'asc' ? -1 : 1))
      const size = Math.min(Number(p.page_size) > 0 ? Number(p.page_size) : 20, 1000)
      const page = Number(p.page) > 0 ? Number(p.page) : 1
      return { items: rows.slice((page - 1) * size, page * size), total: rows.length, page, page_size: size, pages: Math.max(1, Math.ceil(rows.length / size)) }
    },
    'GET /admin/usage/stats': (c): UsageStats & { total_account_cost: number } => {
      platform(c)
      const rows = adminFilter(c)
      const sum = (f: (r: UsageRecord) => number) => rows.reduce((s, r) => s + f(r), 0)
      return {
        total_requests: rows.length,
        total_input_tokens: sum((r) => r.input_tokens),
        total_output_tokens: sum((r) => r.output_tokens),
        total_cache_tokens: sum((r) => r.cache_creation_tokens + r.cache_read_tokens),
        total_cache_creation_tokens: sum((r) => r.cache_creation_tokens),
        total_cache_read_tokens: sum((r) => r.cache_read_tokens),
        total_tokens: sum((r) => r.input_tokens + r.output_tokens + r.cache_creation_tokens + r.cache_read_tokens),
        total_cost: Number(sum((r) => r.total_cost).toFixed(6)),
        total_actual_cost: Number(sum((r) => r.actual_cost).toFixed(6)),
        total_account_cost: Number(sum((r) => r.total_cost).toFixed(6)),
        average_duration_ms: rows.length ? sum((r) => r.duration_ms ?? 0) / rows.length : 0
      }
    },
    'GET /admin/usage/search-users': (c) => {
      platform(c)
      const needle = str(q(c).q).toLowerCase()
      if (!needle) return []
      return mockAllUsageMembers()
        .map((m) => ({ id: m.native_user_id, email: `${m.team.code}-${m.email}`, deleted: m.status === 'removed' }))
        .filter((u) => u.email.toLowerCase().includes(needle))
        .slice(0, 30)
    },
    'GET /admin/usage/search-api-keys': (c) => {
      platform(c)
      const p = q(c)
      const needle = str(p.q).toLowerCase()
      const members = mockAllUsageMembers().filter((m) => p.user_id === undefined || m.native_user_id === Number(p.user_id))
      return members
        .flatMap((m) => keysOf(m.member_id).map((k) => ({ id: k.id, name: k.name, user_id: m.native_user_id })))
        .filter((k) => !needle || k.name.toLowerCase().includes(needle))
        .slice(0, 30)
    }
    // GET /admin/accounts (the account picker of the usage filter) is answered by accountsData.ts.
  }
}

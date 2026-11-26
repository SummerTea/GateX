/**
 * Mock of upstream's account endpoints (`/admin/accounts*`, platform administrator only), faithful to
 * backend/internal/handler/admin/account_handler.go and service/admin_account.go:
 *
 * - responses are redacted: no `api_key`, `credentials_status.has_api_key` instead (SensitiveCredentialKeys);
 * - PUT is a partial update with the merge rules that bite: a non-empty `credentials` DELETES the non-sensitive
 *   keys it does not carry (sensitive keys not sent are kept); `extra` is REPLACED as a whole (a few managed
 *   keys survive); `group_ids: []` unbinds every group; `load_factor <= 0` clears it;
 * - a create without `group_ids` binds the platform's default group;
 * - joining a group that holds accounts of the other channel (Anthropic vs Antigravity) answers
 *   409 `{error:'mixed_channel_warning', message}` (NOT the usual envelope) unless `confirm_mixed_channel_risk`;
 * - POST /:id/test is an SSE stream that answers HTTP 200 even when the test fails (served through the fetch
 *   shim of `mockAccountTestFetch`, since axios cannot read a stream).
 */
import { MOCK_ADMIN_GROUPS } from './subscriptionData'
import { GROUPS } from './userData'
import { MockReply } from './teamData'

interface Req {
  url?: string
  headers: unknown
  params?: unknown
}
type Handler = (config: Req, body: unknown) => unknown

export interface AccountsCtx {
  platform: (config: Req) => boolean
  fail: (status: number, reason: string, message: string, data?: unknown) => never
}

/** service.SensitiveCredentialKeys */
const SENSITIVE = [
  'access_token', 'refresh_token', 'id_token', 'agent_private_key', 'api_key', 'session_key', 'cookie',
  'password', 'sso_token', 'sso', 'sso-rw', 'clearTextPassword', 'aws_secret_access_key', 'aws_session_token',
  'service_account_json', 'service_account', 'private_key'
]

/**
 * Extra keys the server copies from the stored account into an update that replaces `extra`
 * (service/admin_account.go:698-716): quota usage and the keys of the dedicated services. Everything else not
 * sent (model_rate_limits, openai_responses_supported, ...) is gone after the update.
 */
const MANAGED_EXTRA = [
  'quota_used', 'quota_daily_used', 'quota_daily_start', 'quota_weekly_used', 'quota_weekly_start',
  'grok_billing_snapshot', 'grok_observed_models', 'upstream_model_metadata',
  'upstream_billing_probe_enabled', 'upstream_billing_rate_sync_enabled', 'upstream_billing_probe',
  'ollama_cloud_usage_session', 'ollama_cloud_usage_auto_refresh', 'ollama_cloud_usage_snapshot',
  'codex_auto_reset_credit_state', 'opencode_go_usage_auto_refresh', 'opencode_go_usage_snapshot'
]

interface StoredAccount {
  id: number
  name: string
  notes: string | null
  platform: string
  type: string
  credentials: Record<string, unknown>
  extra: Record<string, unknown>
  proxy_id: number | null
  concurrency: number
  load_factor: number | null
  priority: number
  status: 'active' | 'inactive' | 'error'
  error_message: string
  last_used_at: string | null
  schedulable: boolean
  rate_limit_reset_at: string | null
  overload_until: string | null
  temp_unschedulable_until: string | null
  temp_unschedulable_reason: string
  group_ids: number[]
  created_at: string
  updated_at: string
}

const HOUR = 3600 * 1000
const iso = (offsetMs: number): string => new Date(Date.now() + offsetMs).toISOString()

/**
 * The seed. Ids 1 and 2 are the accounts the usage pages already know (teamUsageData.ts). The credentials carry
 * keys the form does not show (pool_mode, header_overrides, temp_unschedulable_*, extra keys): editing must keep them.
 */
function seed(): StoredAccount[] {
  const base = { notes: null, proxy_id: null, concurrency: 10, load_factor: null, priority: 1, status: 'active' as const, error_message: '', last_used_at: null, schedulable: true, rate_limit_reset_at: null, overload_until: null, temp_unschedulable_until: null, temp_unschedulable_reason: '', created_at: '2026-11-01T08:00:00Z', updated_at: '2026-11-01T08:00:00Z' }
  return [
    {
      ...base,
      id: 1,
      name: 'openai-main',
      notes: '主力 OpenAI 通道',
      platform: 'openai',
      type: 'apikey',
      credentials: {
        base_url: 'https://api.openai.com',
        api_key: 'sk-mock-openai-secret-0000000000',
        model_mapping: { 'gpt-5': 'gpt-5', 'gpt-4o': 'gpt-4o-2024-08-06' },
        custom_error_codes_enabled: true,
        custom_error_codes: [429, 503],
        pool_mode: true,
        pool_mode_retry_count: 3,
        header_override_enabled: true,
        header_overrides: { 'x-team': 'gatex' },
        temp_unschedulable_enabled: true,
        temp_unschedulable_rules: [{ error_code: 503, keywords: ['overloaded'], duration_minutes: 5, description: '过载暂停' }]
      },
      extra: { openai_responses_mode: 'force_responses', openai_responses_supported: true, images_url_to_b64_json: true },
      priority: 1,
      concurrency: 10,
      load_factor: 20,
      last_used_at: iso(-5 * 60 * 1000),
      group_ids: [2]
    },
    { ...base, id: 2, name: 'anthropic-pool', platform: 'anthropic', type: 'apikey', credentials: { base_url: 'https://api.anthropic.com', api_key: 'sk-ant-mock-secret-0000000000', model_mapping: { 'claude-sonnet-5-5': 'claude-sonnet-5-5' } }, extra: {}, proxy_id: 1, priority: 2, group_ids: [1] },
    { ...base, id: 3, name: 'gemini-labs', platform: 'gemini', type: 'apikey', credentials: { base_url: 'https://generativelanguage.googleapis.com', api_key: 'AIza-mock-secret-0000000000', tier_id: 'aistudio_free' }, extra: {}, schedulable: false, group_ids: [3] },
    { ...base, id: 4, name: 'kimi-coding', platform: 'kimi', type: 'apikey', credentials: { base_url: 'https://api.kimi.com/coding', api_key: 'sk-kimi-mock-secret-0000000000', account_mode: 'coding', api_protocol: 'anthropic' }, extra: {}, group_ids: [] },
    { ...base, id: 5, name: 'claude-max-oauth', platform: 'anthropic', type: 'oauth', credentials: { access_token: 'at-mock-secret', refresh_token: 'rt-mock-secret', plan_type: 'max' }, extra: {}, group_ids: [1] },
    { ...base, id: 6, name: 'openai-limited', platform: 'openai', type: 'apikey', credentials: { base_url: 'https://api.openai.com', api_key: 'sk-mock-limited-secret-00000000' }, extra: {}, rate_limit_reset_at: iso(HOUR), group_ids: [2] },
    { ...base, id: 7, name: 'anthropic-broken', platform: 'anthropic', type: 'apikey', credentials: { base_url: 'https://api.anthropic.com', api_key: 'sk-ant-mock-broken-0000000000', model_mapping: { 'claude-opus-5-5': 'claude-opus-5-5' } }, extra: { model_rate_limits: { 'claude-opus-5-5': { rate_limited_at: iso(-HOUR), rate_limit_reset_at: iso(HOUR) } } }, status: 'error', error_message: 'API error: 401 invalid x-api-key', group_ids: [1] },
    { ...base, id: 8, name: 'antigravity-main', platform: 'antigravity', type: 'oauth', credentials: { access_token: 'at-mock-ag-secret' }, extra: {}, group_ids: [1] }
  ]
}

let accounts: StoredAccount[] = seed()
let nextId = 100

/** Groups a test added (see addMockDefaultGroup); removed again by the reset so no other mock sees them. */
const addedGroups: number[] = []

/**
 * Test hook: an active group named `<platform>-default`, the one a create with no groups binds. The seed has none
 * (like the walk environment), so a test that needs it adds it. Returns its id.
 */
export function addMockDefaultGroup(platform: string): number {
  const id = 900 + addedGroups.length
  GROUPS.push({ id, name: `${platform}-default`, description: '', platform, rate_multiplier: 1, is_exclusive: false, status: 'active', subscription_type: 'standard' } as (typeof GROUPS)[number])
  addedGroups.push(id)
  return id
}

export function resetAccountsData(): void {
  for (const id of addedGroups.splice(0)) {
    const at = GROUPS.findIndex((g) => g.id === id)
    if (at !== -1) GROUPS.splice(at, 1)
  }
  accounts = seed()
  nextId = 100
  testPlans.clear()
  testCalls.length = 0
}

/** Test hook: what the mock server holds (the secret included), to prove what an edit kept or lost. */
export function mockAccountRecord(id: number): StoredAccount | undefined {
  const a = accounts.find((x) => x.id === id)
  return a ? JSON.parse(JSON.stringify(a)) : undefined
}

/** The accounts as the model catalog mock reads them (a copy, secrets included: the catalog mock never returns them). */
export const mockAccountsSnapshot = (): StoredAccount[] => JSON.parse(JSON.stringify(accounts)) as StoredAccount[]

/** How many accounts are bound to a group (the group list's `account_count`). */
export const mockGroupAccountCount = (groupId: number): number => accounts.filter((a) => a.group_ids.includes(groupId)).length

/** Test hook: set a stored account directly (a rate limit, a different state). */
export function patchMockAccount(id: number, patch: Partial<StoredAccount>): void {
  const a = accounts.find((x) => x.id === id)
  if (a) Object.assign(a, patch)
}

/**
 * The store as the GateX provider mock (providerOnboardData.ts) works on it: the live accounts, their redacted view,
 * the list's runtime status filter, and an account created the way upstream's admin service creates one for GateX
 * (no group at all: SkipDefaultGroupBind).
 */
export const mockAccountStore = {
  all: (): StoredAccount[] => accounts,
  find: (id: number): StoredAccount | undefined => accounts.find((x) => x.id === id),
  view: (a: StoredAccount) => redact(a),
  matchesStatus: (a: StoredAccount, status: string): boolean => matchesStatus(a, status),
  create(a: Pick<StoredAccount, 'name' | 'platform' | 'credentials' | 'extra' | 'concurrency' | 'priority' | 'load_factor'>): StoredAccount {
    const at = new Date().toISOString()
    const row: StoredAccount = {
      ...a,
      id: nextId++,
      notes: null,
      proxy_id: null,
      type: 'apikey',
      status: 'active',
      error_message: '',
      last_used_at: null,
      schedulable: true,
      rate_limit_reset_at: null,
      overload_until: null,
      temp_unschedulable_until: null,
      temp_unschedulable_reason: '',
      group_ids: [],
      created_at: at,
      updated_at: at
    }
    accounts.push(row)
    return row
  }
}
export type MockStoredAccount = StoredAccount

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const q = (c: Req) => (c.params ?? {}) as Record<string, string | undefined>
const idOf = (c: Req): number => Number(/\/admin\/accounts\/(\d+)/.exec(String(c.url))?.[1])

function redact(a: StoredAccount) {
  const credentials: Record<string, unknown> = {}
  const status: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(a.credentials)) {
    if (SENSITIVE.includes(k)) status[`has_${k}`] = true
    else credentials[k] = v
  }
  const all = MOCK_ADMIN_GROUPS()
  const groups = a.group_ids.map((id) => all.find((g) => g.id === id)).filter((g) => !!g).map((g) => ({ id: g!.id, name: g!.name, platform: g!.platform, subscription_type: g!.subscription_type }))
  return {
    ...JSON.parse(JSON.stringify(a)),
    credentials,
    // omitempty: an account with nothing secret has no credentials_status at all.
    ...(Object.keys(status).length > 0 ? { credentials_status: status } : {}),
    current_concurrency: a.id % 3,
    groups,
    group_ids: [...a.group_ids]
  }
}

const future = (v: string | null): boolean => !!v && Date.parse(v) > Date.now()

/** The runtime filters of the list (accountListFilteredQuery). */
function matchesStatus(a: StoredAccount, status: string): boolean {
  const limited = future(a.rate_limit_reset_at)
  const temp = future(a.temp_unschedulable_until)
  switch (status) {
    case '':
      return true
    case 'active':
      return a.status === 'active' && a.schedulable && !limited && !temp
    case 'rate_limited':
      return a.status === 'active' && limited && !temp
    case 'temp_unschedulable':
      return a.status === 'active' && temp
    case 'unschedulable':
      return a.status === 'active' && !a.schedulable && !limited && !temp
    default:
      return a.status === status
  }
}

const SORTS: Record<string, (a: StoredAccount) => string | number> = {
  name: (a) => a.name,
  id: (a) => a.id,
  status: (a) => a.status,
  schedulable: (a) => Number(a.schedulable),
  priority: (a) => a.priority,
  last_used_at: (a) => a.last_used_at ?? '',
  created_at: (a) => a.created_at
}

/** AdminService.checkMixedChannelRisk: Anthropic and Antigravity accounts must not share a group unprompted. */
function mixedChannel(platform: string, groupIds: number[], selfId: number): string | null {
  const channel = (p: string): string => (p === 'antigravity' ? 'Antigravity' : p === 'anthropic' ? 'Anthropic' : '')
  const mine = channel(platform)
  if (!mine) return null
  for (const gid of groupIds) {
    for (const other of accounts) {
      if (other.id === selfId || !other.group_ids.includes(gid)) continue
      const theirs = channel(other.platform)
      if (theirs && theirs !== mine) {
        const name = MOCK_ADMIN_GROUPS().find((g) => g.id === gid)?.name ?? `Group ${gid}`
        return `mixed_channel_warning: Group '${name}' contains both ${mine} and ${theirs} accounts. Using mixed channels in the same context may cause thinking block signature validation issues, which will fallback to non-thinking mode for historical messages.`
      }
    }
  }
  return null
}

/**
 * What a create with no groups (`group_ids` absent OR `[]`) binds: the active group named `<platform>-default`,
 * if there is one (service/admin_account.go:499-512); nothing otherwise.
 */
const defaultGroupOf = (platform: string): number[] => {
  const g = MOCK_ADMIN_GROUPS().find((x) => x.platform === platform && x.name === `${platform}-default` && x.status === 'active')
  return g ? [g.id] : []
}

const models = (a: StoredAccount): Array<{ id: string; display_name: string }> => {
  const mapping = a.credentials.model_mapping
  if (isObject(mapping) && Object.keys(mapping).length > 0) return Object.keys(mapping).map((id) => ({ id, display_name: id }))
  const byPlatform: Record<string, string[]> = {
    anthropic: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
    openai: ['gpt-5', 'gpt-5-mini', 'gpt-4o'],
    gemini: ['gemini-2.5-pro', 'gemini-2.5-flash']
  }
  return (byPlatform[a.platform] ?? ['default-model']).map((id) => ({ id, display_name: id }))
}

export function accountsRoutes(ctx: AccountsCtx): Record<string, Handler> {
  const admin = (c: Req): void => {
    if (!ctx.platform(c)) ctx.fail(403, 'FORBIDDEN', 'Admin access required')
  }
  const find = (c: Req): StoredAccount => {
    admin(c)
    const a = accounts.find((x) => x.id === idOf(c))
    if (!a) ctx.fail(404, 'ACCOUNT_NOT_FOUND', 'account not found')
    return a
  }
  const mixed = (message: string) => new MockReply(409, { error: 'mixed_channel_warning', message })
  const groupsExist = (ids: unknown): number[] => {
    if (!Array.isArray(ids)) return ctx.fail(400, 'INVALID_REQUEST', 'Invalid request: group_ids must be an array')
    const list = ids.map(Number)
    if (list.some((id) => !MOCK_ADMIN_GROUPS().some((g) => g.id === id))) ctx.fail(404, 'GROUP_NOT_FOUND', 'group not found')
    return list
  }
  const now = (): string => new Date().toISOString()

  return {
    'GET /admin/accounts': (c) => {
      admin(c)
      const p = q(c)
      const needle = (p.search ?? '').trim().toLowerCase()
      const group = p.group ?? ''
      let rows = accounts.filter(
        (a) =>
          (!p.platform || a.platform === p.platform) &&
          (!p.type || a.type === p.type) &&
          matchesStatus(a, p.status ?? '') &&
          (!needle || a.name.toLowerCase().includes(needle)) &&
          (group === '' ? true : group === 'ungrouped' ? a.group_ids.length === 0 : a.group_ids.includes(Number(group)))
      )
      const key = SORTS[p.sort_by ?? ''] ?? SORTS.name
      const dir = p.sort_order === 'desc' ? -1 : 1
      rows = [...rows].sort((x, y) => {
        const a = key(x)
        const b = key(y)
        return ((a < b ? -1 : a > b ? 1 : 0) || x.id - y.id) * dir
      })
      const num = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : NaN)
      const page = num(p.page) > 0 ? num(p.page) : 1
      const size = num(p.page_size) > 0 && num(p.page_size) <= 1000 ? num(p.page_size) : 20
      // lite=1 (account_handler.go:805-808, 845-856; dto/types.go AccountListItem): the compact item keeps group_ids, drops `groups`.
      const lite = p.lite === '1' || p.lite === 'true'
      const shape = (a: StoredAccount) => {
        const { groups: _groups, ...compact } = redact(a)
        void _groups
        return lite ? compact : redact(a)
      }
      return { items: rows.slice((page - 1) * size, page * size).map(shape), total: rows.length, page, page_size: size, pages: Math.max(1, Math.ceil(rows.length / size)) }
    },

    'GET /admin/accounts/:id': (c) => redact(find(c)),

    'POST /admin/accounts': (c, raw) => {
      admin(c)
      const b = (raw ?? {}) as Record<string, unknown>
      if (typeof b.name !== 'string' || !b.name.trim()) ctx.fail(400, 'INVALID_REQUEST', 'Invalid request: name is required')
      if (typeof b.platform !== 'string' || !b.platform) ctx.fail(400, 'INVALID_REQUEST', 'Invalid request: platform is required')
      if (!['oauth', 'setup-token', 'apikey', 'upstream', 'bedrock', 'service_account'].includes(String(b.type))) ctx.fail(400, 'INVALID_REQUEST', 'Invalid request: invalid type')
      if (!isObject(b.credentials)) ctx.fail(400, 'INVALID_REQUEST', 'Invalid request: credentials is required')
      let groupIds = b.group_ids === undefined || b.group_ids === null ? [] : groupsExist(b.group_ids)
      if (groupIds.length === 0) groupIds = defaultGroupOf(b.platform)
      const warning = b.confirm_mixed_channel_risk === true ? null : mixedChannel(b.platform, groupIds, 0)
      if (warning) return mixed(warning)
      const a: StoredAccount = {
        id: nextId++,
        name: b.name.trim(),
        notes: typeof b.notes === 'string' ? b.notes : null,
        platform: b.platform,
        type: String(b.type),
        credentials: { ...b.credentials },
        extra: isObject(b.extra) ? { ...b.extra } : {},
        proxy_id: typeof b.proxy_id === 'number' && b.proxy_id > 0 ? b.proxy_id : null,
        concurrency: typeof b.concurrency === 'number' && b.concurrency > 0 ? b.concurrency : 3,
        load_factor: typeof b.load_factor === 'number' && b.load_factor > 0 ? b.load_factor : null,
        priority: typeof b.priority === 'number' ? b.priority : 50,
        status: 'active',
        error_message: '',
        last_used_at: null,
        schedulable: true,
        rate_limit_reset_at: null,
        overload_until: null,
        temp_unschedulable_until: null,
        temp_unschedulable_reason: '',
        group_ids: groupIds,
        created_at: now(),
        updated_at: now()
      }
      accounts.push(a)
      return redact(a)
    },

    'PUT /admin/accounts/:id': (c, raw) => {
      const a = find(c)
      const b = (raw ?? {}) as Record<string, unknown>
      if (b.status !== undefined && !['active', 'inactive', 'error'].includes(String(b.status)) && b.status !== '') ctx.fail(400, 'INVALID_REQUEST', 'Invalid request: invalid status')
      // admin_account.go: `errors.New("load_factor must be <= 10000")` is a plain Go error: 500, no reason, message hidden.
      if (typeof b.load_factor === 'number' && b.load_factor > 10000) ctx.fail(500, '', 'internal error')
      // Validated first, applied after: a refused update changes nothing.
      let groupIds: number[] | undefined
      if (b.group_ids !== undefined && b.group_ids !== null) {
        groupIds = groupsExist(b.group_ids)
        const warning = b.confirm_mixed_channel_risk === true ? null : mixedChannel(a.platform, groupIds, a.id)
        if (warning) return mixed(warning)
      }
      if (typeof b.name === 'string' && b.name.trim()) a.name = b.name.trim()
      if (b.notes !== undefined) a.notes = typeof b.notes === 'string' ? b.notes : null
      if (typeof b.concurrency === 'number') a.concurrency = b.concurrency
      if (typeof b.priority === 'number') a.priority = b.priority
      if (typeof b.load_factor === 'number') a.load_factor = b.load_factor > 0 ? b.load_factor : null
      if (typeof b.status === 'string' && b.status) a.status = b.status as StoredAccount['status']
      if (isObject(b.credentials) && Object.keys(b.credentials).length > 0) {
        // MergePreservingSensitiveCreds: the request decides every non-sensitive key; a sensitive key it does not carry stays.
        const merged: Record<string, unknown> = { ...b.credentials }
        for (const k of SENSITIVE) if (!(k in b.credentials) && k in a.credentials) merged[k] = a.credentials[k]
        a.credentials = merged
      }
      if (isObject(b.extra)) {
        const kept: Record<string, unknown> = {}
        for (const k of MANAGED_EXTRA) if (k in a.extra) kept[k] = a.extra[k]
        a.extra = { ...kept, ...b.extra }
      }
      if (groupIds) a.group_ids = groupIds
      a.updated_at = now()
      return redact(a)
    },

    'DELETE /admin/accounts/:id': (c) => {
      const a = find(c)
      accounts = accounts.filter((x) => x !== a)
      return { message: 'Account deleted successfully' }
    },

    'POST /admin/accounts/:id/schedulable': (c, raw) => {
      const a = find(c)
      const b = (raw ?? {}) as { schedulable?: unknown }
      if (typeof b.schedulable !== 'boolean') ctx.fail(400, 'INVALID_REQUEST', 'Invalid request: schedulable is required')
      a.schedulable = b.schedulable
      return redact(a)
    },

    'POST /admin/accounts/:id/clear-error': (c) => {
      const a = find(c)
      if (a.status === 'error') a.status = 'active'
      a.error_message = ''
      a.rate_limit_reset_at = null
      a.overload_until = null
      a.temp_unschedulable_until = null
      a.temp_unschedulable_reason = ''
      delete a.extra.model_rate_limits
      return redact(a)
    },

    'GET /admin/accounts/:id/models': (c) => models(find(c))
  }
}

/* ---- the test stream ---- */

export interface MockAccountTestPlan {
  /** `error`: the stream carries an `error` event and no `test_complete` (how the upstream service fails a test). */
  outcome?: 'success' | 'error' | 'incomplete'
  error?: string
  /** Pieces of the model's answer; they arrive one by one. */
  chunks?: string[]
  /** The stream waits here before it finishes (tests observe the running state, or abort). */
  hold?: Promise<void>
  /** A refusal before any stream (e.g. 404 account not found): the JSON error body's HTTP status. */
  refuse?: number
  /**
   * With outcome error: the upstream answered 403, which the real test service records on the account (status
   * error, out of scheduling) and nothing undoes by itself.
   */
  breaks?: boolean
}

const testPlans = new Map<number | '*', MockAccountTestPlan>()
export interface MockAccountTestCall {
  id: number
  body: Record<string, unknown>
  authorization: string
}
const testCalls: MockAccountTestCall[] = []

/** Test hook: how the next tests of an account (or of every account) go. */
export function setMockAccountTest(plan: MockAccountTestPlan | null, id: number | '*' = '*'): void {
  if (plan) testPlans.set(id, plan)
  else testPlans.delete(id)
}

/** Test hook: the test requests the mock received (the key `authorization` is the bearer token as sent). */
export const mockAccountTestCalls = (): readonly MockAccountTestCall[] => testCalls

const sse = (e: Record<string, unknown>): string => `data: ${JSON.stringify(e)}\n\n`
const json = (status: number, body: Record<string, unknown>): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/**
 * POST /admin/accounts/:id/test. Chunks of the stream are cut at awkward places (mid-line) on purpose: the
 * reader has to reassemble them.
 */
export function mockAccountTestFetch(ctx: AccountsCtx, config: Req, id: number, body: unknown, signal?: AbortSignal | null): Response {
  if (!ctx.platform(config)) return json(403, { code: 403, message: 'Admin access required', reason: 'FORBIDDEN' })
  const a = accounts.find((x) => x.id === id)
  const b = isObject(body) ? body : {}
  testCalls.push({ id, body: b, authorization: String((config.headers as Record<string, unknown>).Authorization ?? '') })
  const plan = testPlans.get(id) ?? testPlans.get('*') ?? {}
  // The real service reports a missing account inside the stream: 200 and an `error` event.
  if (!a) return new Response(sse({ type: 'error', error: 'Account not found' }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  if (plan.refuse) return json(plan.refuse, { code: plan.refuse, message: 'refused', reason: 'MOCK_REFUSED' })

  const model = typeof b.model_id === 'string' && b.model_id ? b.model_id : models(a)[0].id
  const outcome = plan.outcome ?? 'success'
  const text = sse({ type: 'test_start', model }) + sse({ type: 'status', text: '正在连接上游' })
  const chunks = plan.chunks ?? ['你好，', '这是一次', '连通性测试。']
  const parts: string[] = [text]
  if (outcome === 'error') {
    const error = plan.error ?? 'API returned 401: invalid api key'
    parts.push(sse({ type: 'error', error }))
    // account_test_service.go: a 403 sets the account in error (accountRepo.SetError: unschedulable too).
    if (plan.breaks) Object.assign(a, { status: 'error', error_message: error, schedulable: false })
  } else {
    for (const c of chunks) parts.push(sse({ type: 'content', text: c }))
    if (outcome === 'success') parts.push(sse({ type: 'test_complete', success: true }))
  }
  const all = parts.join('')
  // Cut the stream into pieces that do not respect line or event boundaries.
  const pieces: string[] = []
  for (let i = 0; i < all.length; i += 23) pieces.push(all.slice(i, i + 23))

  const encoder = new TextEncoder()
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const abort = (): void => {
        cancelled = true
        try {
          controller.error(new DOMException('aborted', 'AbortError'))
        } catch {
          /* already closed */
        }
      }
      signal?.addEventListener('abort', abort, { once: true })
      for (const [i, piece] of pieces.entries()) {
        if (cancelled) return
        if (i === 1 && plan.hold) await plan.hold
        if (cancelled) return
        controller.enqueue(encoder.encode(piece))
        await new Promise((r) => setTimeout(r, 0))
      }
      if (plan.hold && pieces.length < 2) await plan.hold
      if (!cancelled) controller.close()
    },
    cancel() {
      cancelled = true
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

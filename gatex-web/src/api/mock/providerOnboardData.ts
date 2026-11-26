/**
 * Mock of 模型供应商 onboarding (`/gatex/admin/providers*`, backend/internal/gatex/httpapi/handlers_providers.go and
 * gatex/providers): the accounts live in the accounts mock (accountsData.ts), the GateX record of each managed
 * account (kind, vendor, model metadata, metrics address) lives here, as gatex_providers does.
 *
 * Faithful on what the page relies on: validation and its field names, a new account joins no group, one
 * model_mapping entry per model, edits that replace only the managed mapping keys, external accounts that take
 * scheduling edits only, claim, recovery, and 同时生成目录草稿 through the catalog mock's own create.
 */
import { CODE_RE, MODEL_TYPES, PROVIDER_KINDS, PROVIDER_LIMITS, SELF_HOSTED_PLATFORMS, type ProviderKind } from '../providers'
import { mockAccountStore, type MockStoredAccount } from './accountsData'

interface Req {
  url?: string
  headers: unknown
  params?: unknown
}
type Handler = (config: Req, body: unknown) => unknown

export interface ProvidersCtx {
  platform: (config: Req) => boolean
  fail: (status: number, reason: string, message: string, data?: unknown) => never
  reply: (status: number, data: unknown) => unknown
  /** The catalog mock's create (POST /gatex/admin/catalog/models) as the same caller: the new id, or why not. */
  createDraft: (config: Req, body: Record<string, unknown>) => { model_id: number } | { reason: string; message: string }
}

interface Meta {
  code: string
  model_type: string
  context_window: number
}

interface Row {
  kind: Exclude<ProviderKind, 'external'>
  vendor: string
  vendor_name: string
  models: Meta[]
  metrics_url: string
}

const CN = ['kimi', 'zhipu', 'deepseek', 'minimax']
const VENDOR_PLATFORMS = [...SELF_HOSTED_PLATFORMS, ...CN]
const VENDOR_RE = /^[a-z0-9-]{1,32}$/
const SCHEDULE = ['priority', 'concurrency', 'load_factor']

let rows: Map<number, Row> | null = null

/**
 * The seed, made on first use (the account store is reset on its own): the official OpenAI account (id 1) is a
 * vendor, and one private deployment is added.
 */
function store(): Map<number, Row> {
  if (rows) return rows
  rows = new Map()
  rows.set(1, { kind: 'vendor', vendor: 'openai', vendor_name: 'OpenAI', metrics_url: '', models: [{ code: 'gpt-5', model_type: 'chat', context_window: 400000 }, { code: 'gpt-4o', model_type: 'chat', context_window: 128000 }] })
  const a = mockAccountStore.create({
    name: 'Qwen3-32B 内部',
    platform: 'openai',
    credentials: { base_url: 'http://10.20.0.8:8000/v1', api_key: 'sk-mock-vllm-secret-0000', model_mapping: { 'qwen3-32b': 'Qwen/Qwen3-32B' } },
    extra: { openai_responses_mode: 'force_chat_completions' },
    concurrency: 16,
    priority: 1,
    load_factor: null
  })
  rows.set(a.id, { kind: 'self_hosted', vendor: '', vendor_name: '', metrics_url: 'http://10.20.0.8:8000/metrics', models: [{ code: 'qwen3-32b', model_type: 'chat', context_window: 32768 }] })
  return rows
}

export function resetProviderOnboardData(): void {
  rows = null
}

/** Test hook: the GateX record of an account (undefined: external). */
export const mockProviderRow = (id: number): Row | undefined => {
  const r = store().get(id)
  return r ? JSON.parse(JSON.stringify(r)) : undefined
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const idOf = (c: Req): number => Number(/\/admin\/providers\/(\d+)/.exec(String(c.url))?.[1])
const mapping = (a: MockStoredAccount): Record<string, unknown> => (isObject(a.credentials.model_mapping) ? a.credentials.model_mapping : {})
const official = (base: string): boolean => {
  try {
    return new URL(base).hostname.toLowerCase() === 'api.openai.com'
  } catch {
    return false
  }
}

/** providers.openAIExtra: the official API gets the Responses WebSocket switch, anything else Chat Completions only. */
function openAIExtra(extra: Record<string, unknown>, base: string): Record<string, unknown> {
  const out = { ...extra }
  if (official(base)) {
    delete out.openai_responses_mode
    out.openai_apikey_responses_websockets_v2_enabled = true
  } else {
    out.openai_responses_mode = 'force_chat_completions'
    delete out.openai_apikey_responses_websockets_v2_enabled
  }
  return out
}

function modelsOf(a: MockStoredAccount, row: Row | undefined) {
  const m = mapping(a)
  if (row) return row.models.map((x) => ({ ...x, upstream: typeof m[x.code] === 'string' ? (m[x.code] as string) : '' }))
  return Object.keys(m)
    .filter((k) => !k.includes('*'))
    .sort()
    .map((k) => ({ code: k, upstream: (m[k] as string) || k, model_type: '', context_window: 0 }))
}

function item(a: MockStoredAccount) {
  const row = store().get(a.id)
  return {
    ...mockAccountStore.view(a),
    provider: {
      kind: row?.kind ?? 'external',
      vendor: row?.vendor ?? '',
      vendor_name: row?.vendor_name ?? '',
      metrics_url: row?.metrics_url ?? '',
      models: modelsOf(a, row),
      needs_recovery: a.status === 'error' || !a.schedulable
    }
  }
}

export function providerOnboardRoutes(ctx: ProvidersCtx): Record<string, Handler> {
  const invalid = (field: string, reason: string): never => ctx.fail(400, 'GATEX_PROVIDER_INVALID', 'invalid provider', { field, reason })
  const admin = (c: Req): void => {
    if (!ctx.platform(c)) ctx.fail(403, 'FORBIDDEN', 'Admin access required')
  }
  const find = (c: Req): MockStoredAccount => {
    admin(c)
    const a = mockAccountStore.find(idOf(c))
    if (!a) return ctx.fail(404, 'GATEX_PROVIDER_NOT_FOUND', 'provider not found')
    return a
  }

  const url = (field: string, v: unknown, required: boolean): string => {
    const s = str(v)
    if (!s) return required ? invalid(field, 'required') : ''
    let ok = false
    try {
      const u = new URL(s)
      ok = (u.protocol === 'http:' || u.protocol === 'https:') && !!u.host && !u.username && !/\s/.test(s) && s.length <= PROVIDER_LIMITS.url
    } catch {
      ok = false
    }
    return ok ? s : invalid(field, 'an http(s) URL')
  }

  const schedule = (b: Record<string, unknown>): { priority?: number; concurrency?: number; load_factor?: number } => {
    const out: Record<string, number> = {}
    const lim: Record<string, [number, number]> = { priority: [0, PROVIDER_LIMITS.priority], concurrency: [1, PROVIDER_LIMITS.concurrency], load_factor: [0, PROVIDER_LIMITS.loadFactor] }
    for (const k of SCHEDULE) {
      if (b[k] === undefined || b[k] === null) continue
      const v = b[k]
      if (typeof v !== 'number' || !Number.isInteger(v) || v < lim[k][0] || v > lim[k][1]) invalid(k, 'out of range')
      out[k] = v as number
    }
    return out
  }

  /** providers.CreateInput.normalize: the same order of checks, the same field names. */
  function normalize(b: Record<string, unknown>, kind: string, platform: string, keyRequired: boolean) {
    if (kind !== 'self_hosted' && kind !== 'vendor') invalid('kind', 'self_hosted or vendor')
    const platforms: readonly string[] = kind === 'self_hosted' ? SELF_HOSTED_PLATFORMS : VENDOR_PLATFORMS
    if (!platforms.includes(platform)) invalid('platform', kind === 'self_hosted' ? 'openai, anthropic or gemini' : 'unsupported platform')
    const name = str(b.name)
    if (!name) invalid('name', 'required')
    if (name.length > PROVIDER_LIMITS.name) invalid('name', 'at most 100 characters')
    const vendor = str(b.vendor)
    const vendorName = str(b.vendor_name)
    if (kind === 'self_hosted' && (vendor || vendorName)) invalid('vendor', 'a private deployment has no vendor')
    if (kind === 'vendor' && !VENDOR_RE.test(vendor)) invalid('vendor', 'required: lower-case letters, digits and - only')
    const baseUrl = url('base_url', b.base_url, true)
    const apiKey = str(b.api_key)
    if (!apiKey && keyRequired) invalid('api_key', 'required')
    if (/\s/.test(apiKey) || apiKey.length > PROVIDER_LIMITS.apiKey) invalid('api_key', 'no spaces, at most 2000 characters')
    const metricsUrl = url('metrics_url', b.metrics_url, false)
    let mode = str(b.account_mode)
    if (!CN.includes(platform)) {
      if (mode) invalid('account_mode', 'only for kimi, zhipu, deepseek and minimax')
    } else {
      mode = mode || 'payg'
      if (mode !== 'payg' && mode !== 'coding') invalid('account_mode', 'payg or coding')
      if (mode === 'coding' && platform === 'deepseek') invalid('account_mode', 'deepseek has pay-as-you-go only')
    }
    const sched = schedule(b)
    const raw = Array.isArray(b.models) ? b.models : []
    if (raw.length === 0) invalid('models', 'at least one model')
    if (kind === 'self_hosted' && raw.length !== 1) invalid('models', 'a private deployment serves exactly one model')
    if (raw.length > PROVIDER_LIMITS.models) invalid('models', 'at most 100 models')
    const seen = new Set<string>()
    const models = raw.map((x, i) => {
      const o = isObject(x) ? x : {}
      const code = str(o.code).toLowerCase()
      const upstream = str(o.upstream)
      const type = str(o.model_type) || 'chat'
      const cw = o.context_window === undefined ? 0 : o.context_window
      if (!CODE_RE.test(code)) invalid(`models.${i}.code`, 'lower-case letters, digits and . _ / - only, at most 128 characters')
      if (platform === 'gemini' && code.includes('/')) invalid(`models.${i}.code`, 'no / on gemini')
      if (!upstream || upstream.length > PROVIDER_LIMITS.upstream || /[\s*]/.test(upstream)) invalid(`models.${i}.upstream`, 'required, at most 200 characters, no spaces or *')
      if (!(MODEL_TYPES as readonly string[]).includes(type)) invalid(`models.${i}.model_type`, 'unknown model type')
      if (typeof cw !== 'number' || !Number.isInteger(cw) || cw < 0 || cw > PROVIDER_LIMITS.contextWindow) invalid(`models.${i}.context_window`, 'out of range')
      if (seen.has(code)) invalid(`models.${i}.code`, 'used twice')
      seen.add(code)
      return { code, upstream, model_type: type, context_window: cw as number }
    })
    return { name, vendor, vendorName, baseUrl, apiKey, metricsUrl, mode, sched, models }
  }

  return {
    'GET /gatex/admin/providers': (c) => {
      admin(c)
      const p = (c.params ?? {}) as Record<string, string | undefined>
      const kind = p.kind ?? ''
      if (kind && !(PROVIDER_KINDS as readonly string[]).includes(kind)) invalid('kind', 'self_hosted, vendor or external')
      const sortBy = p.sort_by || 'name'
      if (!['name', 'status', 'priority', 'last_used_at', 'created_at'].includes(sortBy)) invalid('sort_by', 'unknown sort key')
      const needle = (p.search ?? '').trim().toLowerCase()
      const group = p.group ?? ''
      const rs = store()
      const list = mockAccountStore
        .all()
        .filter(
          (a) =>
            (!p.platform || a.platform === p.platform) &&
            (!p.type || a.type === p.type) &&
            mockAccountStore.matchesStatus(a, p.status ?? '') &&
            (!needle || a.name.toLowerCase().includes(needle)) &&
            (group === '' ? true : group === 'ungrouped' ? a.group_ids.length === 0 : a.group_ids.includes(Number(group))) &&
            (!kind || (rs.get(a.id)?.kind ?? 'external') === kind)
        )
      const key = (a: MockStoredAccount): string | number =>
        sortBy === 'priority' ? a.priority : sortBy === 'status' ? a.status : sortBy === 'last_used_at' ? (a.last_used_at ?? '') : sortBy === 'created_at' ? a.created_at : a.name.toLowerCase()
      const dir = p.sort_order === 'desc' ? -1 : 1
      list.sort((x, y) => {
        const a = key(x)
        const b = key(y)
        return (a < b ? -1 : a > b ? 1 : 0) * dir || x.id - y.id
      })
      const page = Math.max(1, Number(p.page) || 1)
      const size = Math.min(1000, Math.max(1, Number(p.page_size) || 20))
      return { items: list.slice((page - 1) * size, page * size).map(item), total: list.length, page, page_size: size, pages: Math.max(1, Math.ceil(list.length / size)) }
    },

    'GET /gatex/admin/providers/:id': (c) => item(find(c)),

    'POST /gatex/admin/providers': (c, raw) => {
      admin(c)
      const b = isObject(raw) ? raw : {}
      const kind = str(b.kind)
      const platform = str(b.platform)
      const n = normalize(b, kind, platform, true)
      const credentials: Record<string, unknown> = { base_url: n.baseUrl, api_key: n.apiKey, model_mapping: Object.fromEntries(n.models.map((m) => [m.code, m.upstream])) }
      if (n.mode) credentials.account_mode = n.mode
      const a = mockAccountStore.create({
        name: n.name,
        platform,
        credentials,
        extra: platform === 'openai' ? openAIExtra({}, n.baseUrl) : {},
        concurrency: n.sched.concurrency ?? 3,
        priority: n.sched.priority ?? 1,
        load_factor: n.sched.load_factor ? n.sched.load_factor : null
      })
      store().set(a.id, { kind: kind as Row['kind'], vendor: n.vendor, vendor_name: n.vendorName, metrics_url: n.metricsUrl, models: n.models.map(({ code, model_type, context_window }) => ({ code, model_type, context_window })) })
      const out: Record<string, unknown> = item(a)
      if (b.create_drafts === true) {
        out.drafts = n.models.map((m) => {
          const r = ctx.createDraft(c, {
            code: m.code,
            platform,
            display_name: kind === 'self_hosted' ? n.name : m.code,
            vendor: n.vendorName,
            model_type: m.model_type,
            context_window: m.context_window,
            sources: [{ account_id: a.id, upstream_model: m.code, enabled: true }]
          })
          return { code: m.code, ...r }
        })
      }
      return ctx.reply(201, out)
    },

    'PUT /gatex/admin/providers/:id': (c, raw) => {
      const a = find(c)
      const b = isObject(raw) ? raw : {}
      const full = Object.keys(b).some((k) => !SCHEDULE.includes(k))
      const row = store().get(a.id)
      if (!full) {
        const s = schedule(b)
        if (s.priority !== undefined) a.priority = s.priority
        if (s.concurrency !== undefined) a.concurrency = s.concurrency
        if (s.load_factor !== undefined) a.load_factor = s.load_factor > 0 ? s.load_factor : null
        a.updated_at = new Date().toISOString()
        return item(a)
      }
      if (!row) return ctx.fail(409, 'GATEX_PROVIDER_EXTERNAL_READONLY', 'the credentials of an external account are read-only')
      const n = normalize(b, row.kind, a.platform, false)
      const m: Record<string, unknown> = { ...mapping(a) }
      for (const x of row.models) delete m[x.code]
      for (const x of n.models) m[x.code] = x.upstream
      const credentials: Record<string, unknown> = { ...a.credentials, model_mapping: m, base_url: n.baseUrl }
      if (n.apiKey) credentials.api_key = n.apiKey
      if (n.mode) credentials.account_mode = n.mode
      if (a.platform === 'openai' && official(str(a.credentials.base_url)) !== official(n.baseUrl)) a.extra = openAIExtra(a.extra, n.baseUrl)
      a.credentials = credentials
      a.name = n.name
      if (n.sched.priority !== undefined) a.priority = n.sched.priority
      if (n.sched.concurrency !== undefined) a.concurrency = n.sched.concurrency
      if (n.sched.load_factor !== undefined) a.load_factor = n.sched.load_factor > 0 ? n.sched.load_factor : null
      a.updated_at = new Date().toISOString()
      store().set(a.id, { ...row, vendor: n.vendor, vendor_name: n.vendorName, metrics_url: n.metricsUrl, models: n.models.map(({ code, model_type, context_window }) => ({ code, model_type, context_window })) })
      return item(a)
    },

    'POST /gatex/admin/providers/:id/claim': (c, raw) => {
      const a = find(c)
      const b = isObject(raw) ? raw : {}
      if (store().has(a.id)) ctx.fail(409, 'GATEX_PROVIDER_ALREADY_MANAGED', 'the account is already managed')
      if (a.type !== 'apikey') ctx.fail(400, 'GATEX_PROVIDER_NOT_CLAIMABLE', 'only API key accounts can be claimed')
      const vendor = str(b.vendor)
      if (!VENDOR_RE.test(vendor)) invalid('vendor', 'required: lower-case letters, digits and - only')
      const metas = Object.keys(mapping(a))
        .filter((k) => CODE_RE.test(k) && !(a.platform === 'gemini' && k.includes('/')))
        .sort()
        .map((code) => ({ code, model_type: 'chat', context_window: 0 }))
      store().set(a.id, { kind: 'vendor', vendor, vendor_name: str(b.vendor_name), metrics_url: '', models: metas })
      return item(a)
    },

    'POST /gatex/admin/providers/:id/recover': (c) => {
      const a = find(c)
      Object.assign(a, { status: 'active', error_message: '', rate_limit_reset_at: null, overload_until: null, temp_unschedulable_until: null, temp_unschedulable_reason: '', schedulable: true })
      delete a.extra.model_rate_limits
      return item(a)
    }
  }
}

/**
 * Mock of the model catalog management API (backend/internal/gatex/httpapi/handlers_catalog.go, catalog/service.go),
 * platform administrator only. Faithful where it bites: every write checks `row_version` (409
 * GATEX_MODEL_CHANGED), a published version is never edited (the edit becomes the next draft version), code and
 * platform are fixed once published, sources must be API key accounts of the model's platform, prices are per
 * token. Source health comes from the accounts mock (the 模型供应商 page's data).
 */
import type { CatalogCandidate, CatalogDetail, CatalogListItem, CatalogPrices, CatalogSource, CatalogVersion, SourceHealth } from '../catalog'
import { mockAccountsSnapshot } from './accountsData'
import { MockReply } from './teamData'

interface Req {
  url?: string
  headers: unknown
  params?: unknown
}
type Handler = (config: Req, body: unknown) => unknown

export interface CatalogCtx {
  platform: (config: Req) => boolean
  fail: (status: number, reason: string, message: string, data?: unknown) => never
}

interface StoredSource {
  account_id: number
  upstream_model: string
  enabled: boolean
}

type StoredVersion = Omit<CatalogVersion, 'sources'> & { sources: StoredSource[] }

interface StoredModel {
  id: number
  code: string
  platform: string
  status: 'draft' | 'published' | 'delisted'
  access: 'all' | 'granted'
  row_version: number
  last_publish_error: string
  draft: StoredVersion | null
  published: StoredVersion | null
  created_at: string
  updated_at: string
}

const DAY = 86400_000
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString()
const perM = (v: number): number => Number((v / 1_000_000).toPrecision(12))

let versionSeq = 100
function version(no: number, v: Partial<StoredVersion> & Pick<StoredVersion, 'display_name' | 'vendor'>, sources: StoredSource[], frozen: boolean, at: string): StoredVersion {
  return {
    id: ++versionSeq,
    version_no: no,
    model_type: 'chat',
    context_window: 0,
    description: '',
    billing_mode: 'token',
    prices: {},
    ...v,
    frozen,
    updated_at: at,
    sources
  }
}

const src = (account_id: number, upstream_model: string, enabled = true): StoredSource => ({ account_id, upstream_model, enabled })

function seed(): StoredModel[] {
  versionSeq = 100
  const m = (id: number, code: string, platform: string, status: StoredModel['status'], draft: StoredVersion | null, published: StoredVersion | null, updatedAgo: number, extra: Partial<StoredModel> = {}): StoredModel => ({
    id,
    code,
    platform,
    status,
    access: 'all',
    row_version: 3,
    last_publish_error: '',
    draft,
    published,
    created_at: ago(updatedAgo + 20 * DAY),
    updated_at: ago(updatedAgo),
    ...extra
  })
  const gpt5 = version(1, { display_name: 'GPT-5', vendor: 'OpenAI', context_window: 400000, description: 'OpenAI 旗舰推理模型', prices: { input_price: perM(1.25), output_price: perM(10), cache_read_price: perM(0.125) } }, [src(1, 'gpt-5'), src(6, 'gpt-5')], true, ago(2 * DAY))
  const gpt4o = version(1, { display_name: 'GPT-4o', vendor: 'OpenAI', context_window: 128000, prices: { input_price: perM(2.5), output_price: perM(10), cache_read_price: perM(1.25) } }, [src(1, 'gpt-4o-2024-08-06')], true, ago(9 * DAY))
  const gpt4oDraft = version(2, { display_name: 'GPT-4o', vendor: 'OpenAI', context_window: 128000, prices: { input_price: perM(2), output_price: perM(8), cache_read_price: perM(1) } }, [src(1, 'gpt-4o-2024-08-06'), src(6, 'gpt-4o')], false, ago(3 * 3600_000))
  const sonnet = version(1, { display_name: 'Claude Sonnet 5.5', vendor: 'Anthropic', context_window: 200000, prices: { input_price: perM(3), output_price: perM(15), cache_write_price: perM(3.75), cache_read_price: perM(0.3) } }, [src(2, 'claude-sonnet-5-5'), src(7, 'claude-sonnet-5-5')], true, ago(1 * DAY))
  const opus = version(1, { display_name: 'Claude Opus 5.5', vendor: 'Anthropic', context_window: 200000, prices: { input_price: perM(15), output_price: perM(75), cache_write_price: perM(18.75), cache_read_price: perM(1.5) } }, [src(7, 'claude-opus-5-5')], true, ago(6 * DAY))
  const gemini = version(1, { display_name: 'Gemini 2.5 Pro', vendor: 'Google', context_window: 1048576, prices: { input_price: perM(1.25), output_price: perM(10) } }, [src(3, 'gemini-2.5-pro')], false, ago(5 * 3600_000))
  const kimi = version(1, { display_name: 'Kimi K2', vendor: '月之暗面', context_window: 256000 }, [], false, ago(40 * 60_000))
  const image = version(1, { display_name: 'GPT Image 1', vendor: 'OpenAI', model_type: 'image', billing_mode: 'image', prices: { per_request_price: 0.04 } }, [src(1, 'gpt-image-1')], false, ago(4 * DAY))
  const embed = version(1, { display_name: 'Text Embedding 3 Large', vendor: 'OpenAI', model_type: 'embedding', context_window: 8191, prices: { input_price: perM(0.13), output_price: 0 } }, [src(1, 'text-embedding-3-large'), src(6, 'text-embedding-3-large', false)], true, ago(12 * DAY))
  return [
    m(1, 'gpt-5', 'openai', 'published', gpt5, gpt5, 2 * DAY),
    m(2, 'gpt-4o', 'openai', 'published', gpt4oDraft, gpt4o, 3 * 3600_000, { row_version: 5 }),
    m(3, 'claude-sonnet-5-5', 'anthropic', 'published', sonnet, sonnet, 1 * DAY),
    m(4, 'claude-opus-5-5', 'anthropic', 'delisted', opus, opus, 6 * DAY, { access: 'granted' }),
    m(5, 'gemini-2.5-pro', 'gemini', 'draft', gemini, null, 5 * 3600_000, { row_version: 1 }),
    m(6, 'kimi-k2', 'kimi', 'draft', kimi, null, 40 * 60_000, { row_version: 1 }),
    m(7, 'gpt-image-1', 'openai', 'draft', image, null, 4 * DAY, { row_version: 2 }),
    m(8, 'text-embedding-3-large', 'openai', 'published', embed, embed, 12 * DAY)
  ]
}

let models: StoredModel[] = seed()
let nextId = 100

export function resetCatalogData(): void {
  models = seed()
  nextId = 100
}

/** Test hook: what the mock holds for a model. */
export function mockCatalogModel(id: number): StoredModel | undefined {
  const m = models.find((x) => x.id === id)
  return m ? (JSON.parse(JSON.stringify(m)) as StoredModel) : undefined
}

/** Test hook: let another writer change a model in between (the next write with the old row_version is stale). */
export function bumpMockCatalogModel(id: number): void {
  const m = models.find((x) => x.id === id)
  if (m) m.row_version++
}

const CODE_RE = /^[a-z0-9][a-z0-9._:/-]{0,127}$/
const MODEL_TYPES = ['chat', 'embedding', 'rerank', 'image', 'audio', 'video']
const TOKEN_KEYS = ['input_price', 'output_price', 'cache_write_price', 'cache_read_price'] as const

const future = (v: string | null): boolean => !!v && Date.parse(v) > Date.now()

function accounts() {
  return mockAccountsSnapshot()
}

function healthOf(id: number): SourceHealth {
  const a = accounts().find((x) => x.id === id)
  if (!a) return 'missing'
  if (a.status === 'error') return 'error'
  if (a.status !== 'active') return 'disabled'
  if (!a.schedulable || future(a.rate_limit_reset_at) || future(a.overload_until) || future(a.temp_unschedulable_until)) return 'unschedulable'
  return 'healthy'
}

function viewSource(s: StoredSource): CatalogSource {
  const a = accounts().find((x) => x.id === s.account_id)
  return { ...s, account_name: a?.name ?? '', account_platform: a?.platform ?? '', account_status: a?.status ?? '', health: healthOf(s.account_id) }
}

function viewVersion(v: StoredVersion | null): CatalogVersion | null {
  return v ? { ...JSON.parse(JSON.stringify(v)), sources: v.sources.map(viewSource) } : null
}

function base(m: StoredModel) {
  return {
    id: m.id,
    code: m.code,
    platform: m.platform,
    status: m.status,
    access: m.access,
    row_version: m.row_version,
    last_publish_error: m.last_publish_error,
    code_locked: m.published !== null,
    pending_draft: m.draft !== null && m.published !== null && m.draft.id !== m.published.id,
    created_at: m.created_at,
    updated_at: m.updated_at
  }
}

const detail = (m: StoredModel): CatalogDetail => ({ ...base(m), draft: viewVersion(m.draft), published: viewVersion(m.published) })
const listItem = (m: StoredModel): CatalogListItem => ({ ...base(m), version: viewVersion(m.published ?? m.draft) })

const q = (c: Req) => (c.params ?? {}) as Record<string, string | number | undefined>
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function catalogRoutes(ctx: CatalogCtx): Record<string, Handler> {
  const guard = (c: Req) => {
    if (!ctx.platform(c)) ctx.fail(403, 'GATEX_FORBIDDEN', 'platform administrator only')
  }
  const invalid = (field: string, reason: string): never => ctx.fail(400, 'GATEX_MODEL_INVALID', 'invalid model field', { field, reason })
  const modelOf = (c: Req): StoredModel => {
    const id = Number(/\/catalog\/models\/(\d+)/.exec(String(c.url))?.[1])
    const m = models.find((x) => x.id === id)
    return m ?? ctx.fail(404, 'GATEX_MODEL_NOT_FOUND', 'model not found')
  }
  const checkRowVersion = (m: StoredModel, rv: unknown) => {
    if (Number(rv) !== m.row_version) ctx.fail(409, 'GATEX_MODEL_CHANGED', 'the model was changed in the meantime; reload and try again')
  }
  const touch = (m: StoredModel) => {
    m.row_version++
    m.updated_at = new Date().toISOString()
  }

  function checkSources(platform: string, list: StoredSource[], skip: Set<number> = new Set()): void {
    const seen = new Set<number>()
    for (const s of list) {
      if (!(s.account_id > 0)) invalid('sources.account_id', 'required')
      if (!s.upstream_model || /\s/.test(s.upstream_model)) invalid('sources.upstream_model', 'required, no spaces')
      if (seen.has(s.account_id)) ctx.fail(409, 'GATEX_MODEL_SOURCE_EXISTS', 'the account is already a source of this model')
      seen.add(s.account_id)
      if (skip.has(s.account_id)) continue
      const a = accounts().find((x) => x.id === s.account_id)
      if (!a) ctx.fail(400, 'GATEX_MODEL_ACCOUNT_NOT_FOUND', 'a source account does not exist')
      else if (a.type !== 'apikey') ctx.fail(400, 'GATEX_MODEL_ACCOUNT_UNSUPPORTED', 'only API key accounts can serve catalog models')
      else if (a.platform !== platform) ctx.fail(400, 'GATEX_MODEL_PLATFORM_MISMATCH', 'a source account is on another platform than the model')
    }
    if (list.length > 50) ctx.fail(400, 'GATEX_MODEL_TOO_MANY_SOURCES', 'a model has at most 50 sources')
  }

  function readSources(raw: unknown): StoredSource[] {
    if (!Array.isArray(raw)) return []
    return raw.map((x) => {
      const o = isObject(x) ? x : {}
      return { account_id: Number(o.account_id), upstream_model: String(o.upstream_model ?? '').trim(), enabled: o.enabled !== false }
    })
  }

  function readVersion(b: Record<string, unknown>): Omit<StoredVersion, 'id' | 'version_no' | 'frozen' | 'updated_at' | 'sources'> {
    const billing = String(b.billing_mode || 'token') as StoredVersion['billing_mode']
    const type = String(b.model_type || 'chat') as StoredVersion['model_type']
    if (!['token', 'per_request', 'image'].includes(billing)) invalid('billing_mode', 'must be token, per_request or image')
    if (!MODEL_TYPES.includes(type)) invalid('model_type', 'unknown model type')
    const raw = isObject(b.prices) ? b.prices : {}
    const prices: CatalogPrices = {}
    for (const k of [...TOKEN_KEYS, 'per_request_price'] as const) {
      if (raw[k] === undefined || raw[k] === null) continue
      const v = Number(raw[k])
      const isToken = k !== 'per_request_price'
      if (isToken !== (billing === 'token')) invalid(`prices.${k}`, billing === 'token' ? 'not used in token billing' : 'not used in per-request billing')
      if (!Number.isFinite(v) || v < 0 || v > (isToken ? 0.001 : 1000)) invalid(`prices.${k}`, 'out of range')
      prices[k] = v
    }
    const cw = Number(b.context_window ?? 0)
    if (!Number.isInteger(cw) || cw < 0 || cw > 100_000_000) invalid('context_window', 'out of range')
    return {
      display_name: String(b.display_name ?? '').trim(),
      vendor: String(b.vendor ?? '').trim(),
      model_type: type,
      context_window: cw,
      description: String(b.description ?? '').trim(),
      billing_mode: billing,
      prices
    }
  }

  function readHead(b: Record<string, unknown>): { code: string; platform: string; access: StoredModel['access'] } {
    const code = String(b.code ?? '').trim().toLowerCase()
    const platform = String(b.platform ?? '').trim()
    const access = (String(b.access || 'all') as StoredModel['access'])
    if (!CODE_RE.test(code)) invalid('code', 'lower-case letters, digits and . _ : / - only, at most 128 characters')
    if (!/^[a-z][a-z0-9_]{1,31}$/.test(platform) || platform === 'composite') invalid('platform', 'unknown platform')
    if (access !== 'all' && access !== 'granted') invalid('access', 'must be all or granted')
    return { code, platform, access }
  }

  const codeTaken = (code: string, except = 0) => models.some((x) => x.code === code && x.id !== except)

  /** The editable draft: in place when not published yet, else a copy of the newest version. */
  function ensureDraft(m: StoredModel): StoredVersion {
    if (m.draft && !m.draft.frozen) return m.draft
    const baseV = (m.draft ?? m.published)!
    m.draft = { ...JSON.parse(JSON.stringify(baseV)), id: ++versionSeq, version_no: baseV.version_no + 1, frozen: false, updated_at: new Date().toISOString() }
    return m.draft!
  }

  return {
    'GET /gatex/admin/catalog/models': (c) => {
      guard(c)
      const p = q(c)
      const search = String(p.search ?? '').trim().toLowerCase()
      const platform = String(p.platform ?? '')
      const status = String(p.status ?? '')
      if (status && !['draft', 'published', 'delisted'].includes(status)) invalid('status', 'unknown status')
      const rows = models
        .filter((m) => (!platform || m.platform === platform) && (!status || m.status === status))
        .filter((m) => {
          if (!search) return true
          const v = m.published ?? m.draft
          return [m.code, v?.display_name ?? '', v?.vendor ?? ''].some((s) => s.toLowerCase().includes(search))
        })
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id)
      const page = Math.max(1, Number(p.page) || 1)
      const size = Math.min(100, Math.max(1, Number(p.page_size) || 20))
      return { items: rows.slice((page - 1) * size, page * size).map(listItem), total: rows.length, page, page_size: size, pages: Math.max(1, Math.ceil(rows.length / size)) }
    },
    'GET /gatex/admin/catalog/models/:id': (c) => {
      guard(c)
      return detail(modelOf(c))
    },
    'POST /gatex/admin/catalog/models': (c, body) => {
      guard(c)
      const b = isObject(body) ? body : {}
      const head = readHead(b)
      const v = readVersion(b)
      const sources = readSources(b.sources)
      checkSources(head.platform, sources)
      if (codeTaken(head.code)) ctx.fail(409, 'GATEX_MODEL_CODE_TAKEN', 'another model already uses this code')
      const now = new Date().toISOString()
      const draft: StoredVersion = { ...v, id: ++versionSeq, version_no: 1, frozen: false, updated_at: now, sources }
      const m: StoredModel = { id: ++nextId, ...head, status: 'draft', row_version: 1, last_publish_error: '', draft, published: null, created_at: now, updated_at: now }
      models.push(m)
      return new MockReply(201, { code: 0, message: 'success', data: detail(m) })
    },
    'PUT /gatex/admin/catalog/models/:id': (c, body) => {
      guard(c)
      const m = modelOf(c)
      const b = isObject(body) ? body : {}
      checkRowVersion(m, b.row_version)
      const head = readHead(b)
      const v = readVersion(b)
      if (m.published && (head.code !== m.code || head.platform !== m.platform)) ctx.fail(409, 'GATEX_MODEL_CODE_LOCKED', 'code and platform cannot change after the model was published')
      if (codeTaken(head.code, m.id)) ctx.fail(409, 'GATEX_MODEL_CODE_TAKEN', 'another model already uses this code')
      const current = (m.draft ?? m.published)!.sources
      const next = b.sources === undefined ? current : readSources(b.sources)
      // Accounts already on the draft are re-checked only when the platform changes (a vanished one shows as missing).
      checkSources(head.platform, next, head.platform === m.platform ? new Set(current.map((s) => s.account_id)) : new Set())
      const d = ensureDraft(m)
      Object.assign(d, v, { sources: JSON.parse(JSON.stringify(next)), updated_at: new Date().toISOString() })
      Object.assign(m, head)
      touch(m)
      return detail(m)
    },
    'DELETE /gatex/admin/catalog/models/:id': (c) => {
      guard(c)
      const m = modelOf(c)
      checkRowVersion(m, q(c).row_version)
      if (m.published || m.status !== 'draft') ctx.fail(409, 'GATEX_MODEL_NOT_DELETABLE', 'only a draft that was never published can be deleted')
      models = models.filter((x) => x.id !== m.id)
      return {}
    },
    'POST /gatex/admin/catalog/models/:id/sources': (c, body) => {
      guard(c)
      const m = modelOf(c)
      const b = isObject(body) ? body : {}
      checkRowVersion(m, b.row_version)
      const [s] = readSources([b])
      checkSources(m.platform, [s])
      const d = ensureDraft(m)
      if (d.sources.some((x) => x.account_id === s.account_id)) ctx.fail(409, 'GATEX_MODEL_SOURCE_EXISTS', 'the account is already a source of this model')
      d.sources.push(s)
      touch(m)
      return detail(m)
    },
    'DELETE /gatex/admin/catalog/models/:id/sources/:id': (c) => {
      guard(c)
      const m = modelOf(c)
      checkRowVersion(m, q(c).row_version)
      const accountId = Number(/\/sources\/(\d+)/.exec(String(c.url))?.[1])
      const current = (m.draft ?? m.published)!
      if (!current.sources.some((x) => x.account_id === accountId)) ctx.fail(404, 'GATEX_MODEL_SOURCE_NOT_FOUND', 'source not found')
      const d = ensureDraft(m)
      d.sources = d.sources.filter((x) => x.account_id !== accountId)
      touch(m)
      return detail(m)
    },
    'POST /gatex/admin/catalog/models/:id/delist': (c, body) => {
      guard(c)
      const m = modelOf(c)
      checkRowVersion(m, isObject(body) ? body.row_version : undefined)
      if (m.status !== 'published') ctx.fail(409, 'GATEX_MODEL_INVALID_STATE', 'this status change is not allowed now')
      m.status = 'delisted'
      touch(m)
      return detail(m)
    },
    'POST /gatex/admin/catalog/models/:id/relist': (c, body) => {
      guard(c)
      const m = modelOf(c)
      checkRowVersion(m, isObject(body) ? body.row_version : undefined)
      if (m.status !== 'delisted' || !m.published) ctx.fail(409, 'GATEX_MODEL_INVALID_STATE', 'this status change is not allowed now')
      m.status = 'published'
      touch(m)
      return detail(m)
    },
    'GET /gatex/admin/catalog/source-candidates': (c): CatalogCandidate[] => {
      guard(c)
      const platform = String(q(c).platform ?? '')
      return accounts()
        .filter((a) => a.type === 'apikey' && (!platform || a.platform === platform))
        .map((a) => {
          const mapping = isObject(a.credentials.model_mapping) ? a.credentials.model_mapping : {}
          const models = Object.entries(mapping)
            .filter(([k]) => k.trim() && !k.includes('*'))
            .map(([k, v]) => ({ name: k, upstream: typeof v === 'string' && v.trim() && !v.includes('*') ? v.trim() : k }))
            .sort((x, y) => x.name.localeCompare(y.name))
          return { account_id: a.id, name: a.name, platform: a.platform, status: a.status, schedulable: a.schedulable, health: healthOf(a.id), models }
        })
        .sort((x, y) => x.platform.localeCompare(y.platform) || x.name.localeCompare(y.name))
    }
  }
}

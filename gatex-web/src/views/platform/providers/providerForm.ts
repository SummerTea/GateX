/**
 * The model-provider form as data: from an account to the form, from the form to the request.
 *
 * The one rule behind the update builder: PUT /admin/accounts/:id deletes the non-sensitive `credentials` keys the
 * request does not carry, replaces `extra` as a whole and rebinds the groups from `group_ids` (an empty list unbinds
 * all of them). So an update carries only the top-level fields the user changed; when `credentials` or `extra` is
 * carried, it is the account's own detail spread first, then the changed keys on top. Keys the form does not show
 * (pool_mode, header_overrides, temp_unschedulable_*, other extra keys) therefore go back unchanged.
 */
import type { AccountStatus, CreateAccountBody, ProviderAccount, UpdateAccountBody } from '@/api/accounts'
import type { GroupOption } from '@/api/types'

/** Platforms the form creates (the others are multi-protocol providers that need fields this page has no form for). */
export const FORM_PLATFORMS = ['anthropic', 'openai', 'gemini'] as const
export type FormPlatform = (typeof FORM_PLATFORMS)[number]

export const DEFAULT_BASE_URL: Record<FormPlatform, string> = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com',
  gemini: 'https://generativelanguage.googleapis.com'
}

/** Every other platform, and every type but `apikey`, edits the scheduling fields only; credentials go to the console. */
export const isFullForm = (a: { platform: string; type: string }): boolean => a.type === 'apikey' && (FORM_PLATFORMS as readonly string[]).includes(a.platform)

export const GEMINI_TIERS = ['aistudio_free', 'aistudio_paid'] as const
export type GeminiTier = (typeof GEMINI_TIERS)[number]

/** `load_factor` is capped by the server at 10000. */
export const MAX_LOAD_FACTOR = 10000

export const RESPONSES_MODES = ['auto', 'force_responses', 'force_chat_completions'] as const
export type ResponsesMode = (typeof RESPONSES_MODES)[number]

/** The usual upstream error codes offered as chips (useModelWhitelist.commonErrorCodes). */
export const COMMON_ERROR_CODES = [401, 403, 429, 500, 502, 503, 529] as const

export interface MappingRow {
  from: string
  to: string
}

export interface ProviderForm {
  name: string
  notes: string
  platform: string
  baseUrl: string
  /** Typed by the user, never loaded: an account's key does not come back from the server. */
  apiKey: string
  mode: 'whitelist' | 'mapping'
  allowed: string[]
  mappings: MappingRow[]
  errorCodesOn: boolean
  errorCodes: number[]
  responsesMode: ResponsesMode
  /** Gemini on the official address, on create only: the AI Studio tier written as `credentials.tier_id`. */
  geminiTier: GeminiTier
  groupIds: number[]
  priority: string
  concurrency: string
  loadFactor: string
  status: AccountStatus
}

export function blankForm(platform: FormPlatform = 'anthropic'): ProviderForm {
  return {
    name: '',
    notes: '',
    platform,
    baseUrl: DEFAULT_BASE_URL[platform],
    apiKey: '',
    mode: 'whitelist',
    allowed: [],
    mappings: [],
    errorCodesOn: false,
    errorCodes: [],
    responsesMode: 'auto',
    geminiTier: 'aistudio_free',
    groupIds: [],
    priority: '1',
    concurrency: '10',
    loadFactor: '',
    status: 'active'
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** useModelWhitelist.splitModelMappingObject */
function splitMapping(mapping: unknown): { allowed: string[]; mappings: MappingRow[] } {
  const allowed: string[] = []
  const mappings: MappingRow[] = []
  if (!isObject(mapping)) return { allowed, mappings }
  for (const [rawFrom, rawTo] of Object.entries(mapping)) {
    if (typeof rawTo !== 'string') continue
    const from = rawFrom.trim()
    const to = rawTo.trim()
    if (!from || !to) continue
    if (from === to) allowed.push(from)
    else mappings.push({ from, to })
  }
  return { allowed, mappings }
}

const responsesModeOf = (extra: Record<string, unknown> | undefined): ResponsesMode => {
  const v = extra?.openai_responses_mode
  return (RESPONSES_MODES as readonly unknown[]).includes(v) && v !== 'auto' ? (v as ResponsesMode) : 'auto'
}

const codesOf = (credentials: Record<string, unknown> | undefined): number[] =>
  Array.isArray(credentials?.custom_error_codes) ? (credentials!.custom_error_codes as unknown[]).filter((c): c is number => typeof c === 'number') : []

export function formFromAccount(a: ProviderAccount): ProviderForm {
  const c = a.credentials ?? {}
  const { allowed, mappings } = splitMapping(c.model_mapping)
  return {
    name: a.name,
    notes: a.notes ?? '',
    platform: a.platform,
    baseUrl: str(c.base_url),
    apiKey: '',
    mode: mappings.length > 0 && allowed.length === 0 ? 'mapping' : 'whitelist',
    allowed,
    mappings,
    errorCodesOn: c.custom_error_codes_enabled === true,
    errorCodes: codesOf(c),
    responsesMode: responsesModeOf(a.extra),
    geminiTier: 'aistudio_free',
    groupIds: [...(a.group_ids ?? [])],
    priority: String(a.priority),
    concurrency: String(a.concurrency),
    loadFactor: a.load_factor && a.load_factor > 0 ? String(a.load_factor) : '',
    status: a.status
  }
}

/* ---- validation ---- */

/** useModelWhitelist.isValidWildcardPattern: one `*`, at the end. */
const validWildcard = (p: string): boolean => {
  const i = p.indexOf('*')
  return i === -1 || (i === p.length - 1 && p.lastIndexOf('*') === i)
}

const isInt = (s: string, min: number, max = Number.MAX_SAFE_INTEGER): boolean => /^\d+$/.test(s.trim()) && Number(s) >= min && Number(s) <= max && Number.isSafeInteger(Number(s))

export type FormErrorKey =
  | 'nameRequired'
  | 'nameTooLong'
  | 'baseUrlInvalid'
  | 'apiKeyRequired'
  | 'allowedWildcard'
  | 'mappingIncomplete'
  | 'mappingFromWildcard'
  | 'mappingToWildcard'
  | 'errorCodesEmpty'
  | 'priorityInvalid'
  | 'concurrencyInvalid'
  | 'loadFactorInvalid'

export interface ValidateOptions {
  /** Create, or an edit of the full form. False: the scheduling-only form. */
  full: boolean
  creating: boolean
  /** The stored account has an API key (credentials_status.has_api_key); a blank key on edit is only allowed then. */
  hasStoredKey: boolean
  /**
   * The form as loaded (an edit), or null (a create: everything is new). An edit checks only what the user
   * changed, and the credentials only when they will be sent: a value the server stored (a priority of 0, an empty
   * error-code list, a missing key) must not block a rename.
   */
  before: ProviderForm | null
}

const differs = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b)

/** The first message per field, keyed by field name. Only fields the form shows are checked. */
export function validateForm(f: ProviderForm, o: ValidateOptions): Partial<Record<string, FormErrorKey>> {
  const e: Partial<Record<string, FormErrorKey>> = {}
  const b = o.before
  const changed = (k: keyof ProviderForm): boolean => !b || differs(f[k], b[k])
  if (changed('name')) {
    const name = f.name.trim()
    if (!name) e.name = 'nameRequired'
    else if (name.length > 100) e.name = 'nameTooLong'
  }
  if (changed('priority') && !isInt(f.priority, 1)) e.priority = 'priorityInvalid'
  if (changed('concurrency') && !isInt(f.concurrency, 1)) e.concurrency = 'concurrencyInvalid'
  if (changed('loadFactor') && f.loadFactor.trim() !== '' && !isInt(f.loadFactor, 1, MAX_LOAD_FACTOR)) e.loadFactor = 'loadFactorInvalid'
  if (!o.full) return e

  const credentials = !b || credentialsTouched(b, f)
  if (changed('baseUrl')) {
    const base = f.baseUrl.trim()
    if (base && !/^https?:\/\/\S+$/i.test(base)) e.baseUrl = 'baseUrlInvalid'
  }
  if (credentials && f.apiKey.trim() === '' && (o.creating || !o.hasStoredKey)) e.apiKey = 'apiKeyRequired'
  // A create sends the chosen mode only; an edit sends both lists, so each is checked when it changed.
  if (b ? changed('allowed') : f.mode === 'whitelist') {
    if (f.allowed.some((m) => m.includes('*'))) e.allowed = 'allowedWildcard'
  }
  if (b ? changed('mappings') : f.mode === 'mapping') {
    for (const r of f.mappings) {
      const from = r.from.trim()
      const to = r.to.trim()
      if ((from && !to) || (!from && to)) e.mappings = 'mappingIncomplete'
      else if (from && !validWildcard(from)) e.mappings = 'mappingFromWildcard'
      else if (to.includes('*')) e.mappings = 'mappingToWildcard'
      if (e.mappings) break
    }
  }
  if ((changed('errorCodesOn') || changed('errorCodes')) && f.errorCodesOn && f.errorCodes.length === 0) e.errorCodes = 'errorCodesEmpty'
  return e
}

/* ---- the request ---- */

/**
 * `model_mapping` of the form (useModelWhitelist.buildModelMappingObject). `combined` keeps both kinds: an edit
 * uses it, so an entry the open mode does not show survives; a create uses only the chosen mode.
 */
export function buildModelMapping(f: ProviderForm, combined: boolean): Record<string, string> | null {
  const out: Record<string, string> = {}
  if (combined || f.mode === 'whitelist') {
    for (const m of f.allowed) {
      const v = m.trim()
      if (v && !v.includes('*')) out[v] = v
    }
  }
  if (combined || f.mode === 'mapping') {
    for (const r of f.mappings) {
      const from = r.from.trim()
      const to = r.to.trim()
      if (from && to && validWildcard(from) && !to.includes('*')) out[from] = to
    }
  }
  return Object.keys(out).length > 0 ? out : null
}

const sameMapping = (a: Record<string, string> | null, b: Record<string, string> | null): boolean => {
  const x = a ?? {}
  const y = b ?? {}
  const kx = Object.keys(x)
  return kx.length === Object.keys(y).length && kx.every((k) => x[k] === y[k])
}

const effectiveBase = (platform: string, v: string): string => v.trim() || (DEFAULT_BASE_URL as Record<string, string>)[platform] || ''
const sameSet = (a: number[], b: number[]): boolean => a.length === b.length && [...a].sort((x, y) => x - y).every((v, i) => v === [...b].sort((x, y) => x - y)[i])
const num = (s: string): number => Number(s.trim())

/**
 * Whether the credentials section differs from the account as loaded, i.e. whether an update carries `credentials`.
 * The model restriction is compared as the form builds it (so an entry the form cannot express does not count).
 */
function credentialsTouched(before: ProviderForm, f: ProviderForm): boolean {
  return (
    effectiveBase(f.platform, f.baseUrl) !== effectiveBase(f.platform, before.baseUrl) ||
    f.apiKey.trim() !== '' ||
    !sameMapping(buildModelMapping(before, true), buildModelMapping(f, true)) ||
    before.errorCodesOn !== f.errorCodesOn ||
    !sameSet(before.errorCodesOn ? before.errorCodes : [], f.errorCodesOn ? f.errorCodes : [])
  )
}

/**
 * `extra` keys the server copies from the stored account into an update that replaces `extra`
 * (service/admin_account.go:694-716) and refuses from the request (probe, usage-service state, codex seed): they
 * are the server's, so the spread leaves them out. EVERY other key must go back as it is: the server replaces
 * `extra` as a whole, so a key left out of the request is deleted (a left-out `model_rate_limits` would clear the
 * account's model limits, `openai_responses_supported` its capability probe).
 */
const SERVER_MANAGED_EXTRA = new Set([
  'quota_used', 'quota_daily_used', 'quota_daily_start', 'quota_weekly_used', 'quota_weekly_start',
  'grok_billing_snapshot', 'grok_observed_models', 'upstream_model_metadata',
  'upstream_billing_probe', 'upstream_billing_probe_enabled', 'upstream_billing_rate_sync_enabled',
  'ollama_cloud_usage_session', 'ollama_cloud_usage_auto_refresh', 'ollama_cloud_usage_snapshot',
  'opencode_go_usage_auto_refresh', 'opencode_go_usage_snapshot', 'codex_auto_reset_credit_state', 'codex_fingerprint_seed'
])

/** The `extra` an update carries to set the Responses mode: the account's own extra (as just read), with that one key changed. */
export function extraWithMode(extra: Record<string, unknown> | undefined, mode: ResponsesMode): Record<string, unknown> {
  const out = Object.fromEntries(Object.entries(extra ?? {}).filter(([k]) => !SERVER_MANAGED_EXTRA.has(k)))
  if (mode === 'auto') delete out.openai_responses_mode
  else out.openai_responses_mode = mode
  return out
}

/** utils/geminiExplicitCache.isOfficialGeminiBaseUrl: blank, or https://generativelanguage.googleapis.com with no path. */
export function isOfficialGeminiBase(raw: string): boolean {
  const v = raw.trim()
  if (!v) return true
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && u.hostname.toLowerCase() === 'generativelanguage.googleapis.com' && u.port === '' && u.pathname.replace(/\/+$/, '') === '' && u.search === ''
  } catch {
    return false
  }
}

export function createBody(f: ProviderForm): CreateAccountBody {
  const credentials: Record<string, unknown> = { base_url: effectiveBase(f.platform, f.baseUrl), api_key: f.apiKey.trim() }
  // The console writes the AI Studio tier with a new Gemini key on the official address (CreateAccountModal.vue:6167).
  if (f.platform === 'gemini' && isOfficialGeminiBase(f.baseUrl)) credentials.tier_id = f.geminiTier
  const mapping = buildModelMapping(f, false)
  if (mapping) credentials.model_mapping = mapping
  if (f.errorCodesOn) {
    credentials.custom_error_codes_enabled = true
    credentials.custom_error_codes = [...f.errorCodes]
  }
  const body: CreateAccountBody = {
    name: f.name.trim(),
    platform: f.platform,
    type: 'apikey',
    credentials,
    concurrency: num(f.concurrency),
    priority: num(f.priority),
    // Always sent. With no group chosen (absent or []) the server binds the active `<platform>-default` group when
    // one exists (service/admin_account.go:499-512): the form says so before it asks to create.
    group_ids: [...f.groupIds]
  }
  if (f.notes.trim()) body.notes = f.notes.trim()
  if (f.loadFactor.trim()) body.load_factor = num(f.loadFactor)
  if (f.platform === 'openai' && f.responsesMode !== 'auto') body.extra = { openai_responses_mode: f.responsesMode }
  return body
}

/**
 * The PUT body of an edit: only the top-level fields that differ from the account as loaded.
 * `full` is false for an account the form cannot edit credentials of; `credentials` and `extra` are then never sent.
 * Empty object = nothing changed.
 */
export function updateBody(a: ProviderAccount, f: ProviderForm, full: boolean): UpdateAccountBody {
  const body: UpdateAccountBody = {}
  const before = formFromAccount(a)
  if (f.name.trim() !== a.name) body.name = f.name.trim()
  if (f.notes.trim() !== (a.notes ?? '').trim()) body.notes = f.notes.trim()
  if (num(f.priority) !== a.priority) body.priority = num(f.priority)
  if (num(f.concurrency) !== a.concurrency) body.concurrency = num(f.concurrency)
  if (f.loadFactor.trim() !== before.loadFactor) body.load_factor = f.loadFactor.trim() === '' ? 0 : num(f.loadFactor)
  if (f.status !== a.status) body.status = f.status
  if (!sameSet(f.groupIds, a.group_ids ?? [])) body.group_ids = [...f.groupIds]
  if (!full) return body

  const c = a.credentials ?? {}
  const next: Record<string, unknown> = { ...c }
  let credentialsChanged = false
  if (effectiveBase(a.platform, f.baseUrl) !== effectiveBase(a.platform, before.baseUrl)) {
    next.base_url = effectiveBase(a.platform, f.baseUrl)
    credentialsChanged = true
  }
  // A blank key means "keep": the server keeps a sensitive key the request does not carry.
  if (f.apiKey.trim() !== '') {
    next.api_key = f.apiKey.trim()
    credentialsChanged = true
  }
  const mapping = buildModelMapping(f, true)
  if (!sameMapping(buildModelMapping(before, true), mapping)) {
    if (mapping) next.model_mapping = mapping
    else delete next.model_mapping
    credentialsChanged = true
  }
  const codesBefore = before.errorCodesOn ? before.errorCodes : []
  const codesNow = f.errorCodesOn ? f.errorCodes : []
  if (before.errorCodesOn !== f.errorCodesOn || !sameSet(codesBefore, codesNow)) {
    if (f.errorCodesOn) {
      next.custom_error_codes_enabled = true
      next.custom_error_codes = [...f.errorCodes]
    } else {
      delete next.custom_error_codes_enabled
      delete next.custom_error_codes
    }
    credentialsChanged = true
  }
  if (credentialsChanged) body.credentials = next

  if (a.platform === 'openai' && f.responsesMode !== before.responsesMode) {
    body.extra = extraWithMode(a.extra, f.responsesMode)
  }
  return body
}

/**
 * Entries each side of the model restriction holds, as the form holds them: an incomplete mapping row counts, a
 * row nothing was typed into does not.
 */
export function restrictionCounts(f: Pick<ProviderForm, 'allowed' | 'mappings'>): { whitelist: number; mapping: number } {
  return { whitelist: f.allowed.length, mapping: f.mappings.filter((r) => r.from.trim() !== '' || r.to.trim() !== '').length }
}

/** The group a create with no group chosen ends up in: the server binds `<platform>-default` (service/admin_account.go:499-512). */
export const defaultGroupFor = (groups: GroupOption[], platform: string): GroupOption | undefined => groups.find((g) => g.platform === platform && g.name === `${platform}-default`)

/** Whether the groups of the update are being emptied (a confirmation says so). */
export const unbindsAllGroups = (a: ProviderAccount, body: { group_ids?: number[] }): boolean => body.group_ids !== undefined && body.group_ids.length === 0 && (a.group_ids ?? []).length > 0

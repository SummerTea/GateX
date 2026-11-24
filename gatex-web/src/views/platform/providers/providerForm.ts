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

const isInt = (s: string, min: number): boolean => /^\d+$/.test(s.trim()) && Number(s) >= min && Number.isSafeInteger(Number(s))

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
}

/** The first message per field, keyed by field name. Only fields the form shows are checked. */
export function validateForm(f: ProviderForm, o: ValidateOptions): Partial<Record<string, FormErrorKey>> {
  const e: Partial<Record<string, FormErrorKey>> = {}
  const name = f.name.trim()
  if (!name) e.name = 'nameRequired'
  else if (name.length > 100) e.name = 'nameTooLong'
  if (!isInt(f.priority, 1)) e.priority = 'priorityInvalid'
  if (!isInt(f.concurrency, 1)) e.concurrency = 'concurrencyInvalid'
  if (f.loadFactor.trim() !== '' && !isInt(f.loadFactor, 1)) e.loadFactor = 'loadFactorInvalid'
  if (!o.full) return e

  const base = f.baseUrl.trim()
  if (base && !/^https?:\/\/\S+$/i.test(base)) e.baseUrl = 'baseUrlInvalid'
  if (f.apiKey.trim() === '' && (o.creating || !o.hasStoredKey)) e.apiKey = 'apiKeyRequired'
  if (f.mode === 'whitelist') {
    if (f.allowed.some((m) => m.includes('*'))) e.allowed = 'allowedWildcard'
  } else {
    for (const r of f.mappings) {
      const from = r.from.trim()
      const to = r.to.trim()
      if ((from && !to) || (!from && to)) e.mappings = 'mappingIncomplete'
      else if (from && !validWildcard(from)) e.mappings = 'mappingFromWildcard'
      else if (to.includes('*')) e.mappings = 'mappingToWildcard'
      if (e.mappings) break
    }
  }
  if (f.errorCodesOn && f.errorCodes.length === 0) e.errorCodes = 'errorCodesEmpty'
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

const sameMapping = (a: unknown, b: Record<string, string> | null): boolean => {
  const x = isObject(a) ? a : {}
  const y = b ?? {}
  const kx = Object.keys(x)
  return kx.length === Object.keys(y).length && kx.every((k) => x[k] === y[k])
}

const effectiveBase = (platform: string, v: string): string => v.trim() || (DEFAULT_BASE_URL as Record<string, string>)[platform] || ''
const sameSet = (a: number[], b: number[]): boolean => a.length === b.length && [...a].sort((x, y) => x - y).every((v, i) => v === [...b].sort((x, y) => x - y)[i])
const num = (s: string): number => Number(s.trim())

/** utils/geminiExplicitCache.isOfficialGeminiBaseUrl: blank, or https://generativelanguage.googleapis.com with no path. */
function isOfficialGeminiBase(raw: string): boolean {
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
  if (f.platform === 'gemini' && isOfficialGeminiBase(f.baseUrl)) credentials.tier_id = 'aistudio_free'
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
    // Always explicit: without it the server binds `<platform>-default`, which the platform's own teams may not be granted.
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
  if (!sameMapping(c.model_mapping, mapping)) {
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
    const extra: Record<string, unknown> = { ...(a.extra ?? {}) }
    if (f.responsesMode === 'auto') delete extra.openai_responses_mode
    else extra.openai_responses_mode = f.responsesMode
    body.extra = extra
  }
  return body
}

/** Whether the groups of the update are being emptied (a confirmation says so). */
export const unbindsAllGroups = (a: ProviderAccount, body: { group_ids?: number[] }): boolean => body.group_ids !== undefined && body.group_ids.length === 0 && (a.group_ids ?? []).length > 0

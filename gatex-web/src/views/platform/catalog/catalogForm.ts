/**
 * The draft form of the 模型目录 drawer: what the admin types (token prices per million tokens, as upstream's
 * channel page shows them) and what the server stores (per token, service/channel.go). Pure functions, no UI.
 */
import type { BillingMode, CatalogAccess, CatalogDetail, CatalogPrices, CatalogVersion, CreateCatalogBody, ModelType, SourceBody, UpdateCatalogBody } from '@/api/catalog'

export const MTOK = 1_000_000

/** Token price keys, in the order the form shows them. */
export const TOKEN_PRICE_KEYS = ['input_price', 'output_price', 'cache_write_price', 'cache_read_price'] as const
export type TokenPriceKey = (typeof TOKEN_PRICE_KEYS)[number]

/** Bounds of the server (catalog.MaxTokenPrice per token = 1000 per million; MaxRequestPrice). */
export const MAX_MTOK_PRICE = 1000
export const MAX_REQUEST_PRICE = 1000

export const CODE_RE = /^[a-z0-9][a-z0-9._:/-]{0,127}$/

export interface SourceRow {
  account_id: number
  upstream_model: string
  enabled: boolean
}

export interface CatalogForm {
  code: string
  platform: string
  access: CatalogAccess
  display_name: string
  vendor: string
  model_type: ModelType
  context_window: string
  description: string
  billing_mode: BillingMode
  /** Per million tokens, as typed. */
  token: Record<TokenPriceKey, string>
  /** USD per request, as typed. */
  per_request: string
  sources: SourceRow[]
}

export function blankForm(platform = 'openai'): CatalogForm {
  return {
    code: '',
    platform,
    access: 'all',
    display_name: '',
    vendor: '',
    model_type: 'chat',
    context_window: '',
    description: '',
    billing_mode: 'token',
    token: { input_price: '', output_price: '', cache_write_price: '', cache_read_price: '' },
    per_request: '',
    sources: []
  }
}

/** Per token -> per million tokens, without float noise (2.5e-6 -> "2.5"). */
export function perTokenToMTok(v: number | undefined): string {
  if (v === undefined || v === null) return ''
  return String(Number((v * MTOK).toPrecision(12)))
}

/** Per million tokens -> per token; "" -> undefined. */
export function mTokToPerToken(s: string): number | undefined {
  const t = s.trim()
  if (t === '') return undefined
  return Number((Number(t) / MTOK).toPrecision(12))
}

/** The draft the drawer edits: the draft version, else the published one (the server copies it on save). */
export function editedVersion(d: CatalogDetail): CatalogVersion | null {
  return d.draft ?? d.published
}

export function formFromDetail(d: CatalogDetail): CatalogForm {
  const v = editedVersion(d)
  const f = blankForm(d.platform)
  f.code = d.code
  f.access = d.access
  if (!v) return f
  f.display_name = v.display_name
  f.vendor = v.vendor
  f.model_type = v.model_type
  f.context_window = v.context_window ? String(v.context_window) : ''
  f.description = v.description
  f.billing_mode = v.billing_mode
  for (const k of TOKEN_PRICE_KEYS) f.token[k] = perTokenToMTok(v.prices[k])
  f.per_request = v.prices.per_request_price === undefined ? '' : String(v.prices.per_request_price)
  f.sources = v.sources.map((s) => ({ account_id: s.account_id, upstream_model: s.upstream_model, enabled: s.enabled }))
  return f
}

export type FormErrors = Partial<Record<string, string>>

/** Message keys under `catalogAdmin.error`; empty = valid. */
export function validateForm(f: CatalogForm): FormErrors {
  const e: FormErrors = {}
  const code = f.code.trim().toLowerCase()
  if (!code) e.code = 'codeRequired'
  else if (!CODE_RE.test(code)) e.code = 'codeInvalid'
  if (!f.platform) e.platform = 'platformRequired'
  if (f.display_name.trim().length > 100) e.display_name = 'tooLong100'
  if (f.vendor.trim().length > 64) e.vendor = 'tooLong64'
  if (f.description.trim().length > 2000) e.description = 'tooLong2000'
  const cw = f.context_window.trim()
  if (cw !== '' && !(/^\d+$/.test(cw) && Number(cw) <= 100_000_000)) e.context_window = 'contextInvalid'
  if (f.billing_mode === 'token') {
    for (const k of TOKEN_PRICE_KEYS) {
      if (!validPrice(f.token[k], MAX_MTOK_PRICE)) e[k] = 'priceInvalid'
    }
  } else if (!validPrice(f.per_request, MAX_REQUEST_PRICE)) {
    e.per_request_price = 'priceInvalid'
  }
  const seen = new Set<number>()
  f.sources.forEach((s, i) => {
    const m = s.upstream_model.trim()
    if (!m || /\s/.test(m) || m.length > 200) e[`source.${i}`] = 'upstreamInvalid'
    if (seen.has(s.account_id)) e[`source.${i}`] = 'sourceDuplicate'
    seen.add(s.account_id)
  })
  return e
}

function validPrice(s: string, max: number): boolean {
  const t = s.trim()
  if (t === '') return true
  if (!/^\d+(\.\d+)?$/.test(t)) return false
  const n = Number(t)
  return Number.isFinite(n) && n >= 0 && n <= max
}

function pricesOf(f: CatalogForm): CatalogPrices {
  const p: CatalogPrices = {}
  if (f.billing_mode === 'token') {
    for (const k of TOKEN_PRICE_KEYS) {
      const v = mTokToPerToken(f.token[k])
      if (v !== undefined) p[k] = v
    }
  } else if (f.per_request.trim() !== '') {
    p.per_request_price = Number(f.per_request.trim())
  }
  return p
}

function sourcesOf(f: CatalogForm): SourceBody[] {
  return f.sources.map((s) => ({ account_id: s.account_id, upstream_model: s.upstream_model.trim(), enabled: s.enabled }))
}

function versionOf(f: CatalogForm) {
  return {
    display_name: f.display_name.trim(),
    vendor: f.vendor.trim(),
    model_type: f.model_type,
    context_window: f.context_window.trim() === '' ? 0 : Number(f.context_window.trim()),
    description: f.description.trim(),
    billing_mode: f.billing_mode,
    prices: pricesOf(f)
  }
}

export function createBody(f: CatalogForm): CreateCatalogBody {
  return { code: f.code.trim().toLowerCase(), platform: f.platform, access: f.access, ...versionOf(f), sources: sourcesOf(f) }
}

/** The whole draft, sources included (the drawer edits them as one). */
export function updateBody(f: CatalogForm, rowVersion: number): UpdateCatalogBody {
  return { row_version: rowVersion, code: f.code.trim().toLowerCase(), platform: f.platform, access: f.access, ...versionOf(f), sources: sourcesOf(f) }
}

/** Unsaved changes: the form differs from what it was opened with. */
export function isDirty(f: CatalogForm, initial: CatalogForm): boolean {
  return JSON.stringify(f) !== JSON.stringify(initial)
}

/** "$2.5 / $10" per million tokens, or "$0.04 / 次"-style per request (the caller formats the unit). */
export function priceSummary(v: CatalogVersion | null): { kind: 'token' | 'request' | 'none'; input?: string; output?: string; request?: string } {
  if (!v) return { kind: 'none' }
  if (v.billing_mode === 'token') {
    if (v.prices.input_price === undefined && v.prices.output_price === undefined) return { kind: 'none' }
    return { kind: 'token', input: perTokenToMTok(v.prices.input_price) || '-', output: perTokenToMTok(v.prices.output_price) || '-' }
  }
  if (v.prices.per_request_price === undefined) return { kind: 'none' }
  return { kind: 'request', request: String(v.prices.per_request_price) }
}

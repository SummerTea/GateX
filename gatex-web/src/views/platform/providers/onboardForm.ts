/**
 * The forms of 私有化部署 and 接供应商: blank and loaded values, the checks the server makes (gatex/providers
 * providers.go, same field names), and the request bodies. Numbers are typed as text and checked here.
 */
import { CODE_RE, PROVIDER_LIMITS, type CreateProviderBody, type ProviderItem, type UpdateProviderBody } from '@/api/providers'
import { codeOf, presetOf, type VendorPreset } from './presets'

export interface ModelRow {
  /** Picked: sent. Preset rows start picked; a row added by hand is always picked. */
  on: boolean
  upstream: string
  code: string
  /** The code was typed: it no longer follows the upstream id. */
  codeTouched: boolean
  model_type: string
  context_window: string
  /** Added by hand: it can be removed. */
  manual: boolean
}

export interface ScheduleForm {
  priority: string
  concurrency: string
  load_factor: string
}

export interface SelfHostedForm extends ScheduleForm {
  name: string
  platform: string
  base_url: string
  api_key: string
  metrics_url: string
  model: ModelRow
}

export interface VendorForm extends ScheduleForm {
  preset: string
  name: string
  base_url: string
  api_key: string
  models: ModelRow[]
  create_drafts: boolean
}

/** Field → message key under platform.providers.onboard.error. */
export type FormErrors = Record<string, string>

const schedule = (): ScheduleForm => ({ priority: '1', concurrency: '3', load_factor: '' })

export const blankModel = (manual = true): ModelRow => ({ on: true, upstream: '', code: '', codeTouched: false, model_type: 'chat', context_window: '', manual })

export const blankSelfHosted = (): SelfHostedForm => ({ ...schedule(), concurrency: '8', name: '', platform: 'openai', base_url: '', api_key: '', metrics_url: '', model: blankModel(false) })

export const blankVendor = (): VendorForm => ({ ...schedule(), concurrency: '10', preset: '', name: '', base_url: '', api_key: '', models: [], create_drafts: false })

/** The preset's models as rows, all picked. */
export const presetRows = (p: VendorPreset): ModelRow[] =>
  p.models.map((m) => ({ on: true, upstream: m.upstream, code: m.code ?? codeOf(m.upstream), codeTouched: false, model_type: m.model_type ?? 'chat', context_window: m.context_window ? String(m.context_window) : '', manual: false }))

/** A preset fills the address, the name while it is untouched, and the model list. */
export function applyPreset(f: VendorForm, id: string, nameTouched: boolean): void {
  const p = presetOf(id)
  if (!p) return
  f.preset = id
  f.base_url = p.base_url
  if (!nameTouched) f.name = p.id === 'other' ? '' : p.label
  f.models = presetRows(p)
}

const scheduleOf = (p: ProviderItem): ScheduleForm => ({ priority: String(p.priority), concurrency: String(p.concurrency), load_factor: p.load_factor ? String(p.load_factor) : '' })

const rowOf = (m: ProviderItem['provider']['models'][number]): ModelRow => ({
  on: true,
  upstream: m.upstream,
  code: m.code,
  codeTouched: true,
  model_type: m.model_type || 'chat',
  context_window: m.context_window ? String(m.context_window) : '',
  manual: true
})

export function selfHostedFrom(p: ProviderItem): SelfHostedForm {
  const m = p.provider.models[0]
  return {
    ...scheduleOf(p),
    name: p.name,
    platform: p.platform,
    base_url: String(p.credentials?.base_url ?? ''),
    api_key: '',
    metrics_url: p.provider.metrics_url,
    model: m ? rowOf(m) : blankModel(false)
  }
}

export function vendorFrom(p: ProviderItem): VendorForm {
  return {
    ...scheduleOf(p),
    preset: p.provider.vendor,
    name: p.name,
    base_url: String(p.credentials?.base_url ?? ''),
    api_key: '',
    models: p.provider.models.map(rowOf),
    create_drafts: false
  }
}

/** The platform and account mode a vendor form sends: the preset's, else the stored account's. */
export function vendorTarget(f: VendorForm, stored?: ProviderItem | null): { platform: string; account_mode?: string; vendor: string; vendor_name: string } {
  const p = presetOf(f.preset)
  const platform = stored?.platform ?? p?.platform ?? 'openai'
  const storedMode = typeof stored?.credentials?.account_mode === 'string' ? (stored.credentials.account_mode as string) : undefined
  const mode = p && p.platform === platform ? p.account_mode : storedMode
  return { platform, ...(mode ? { account_mode: mode } : {}), vendor: f.preset || stored?.provider.vendor || 'other', vendor_name: p?.label ?? stored?.provider.vendor_name ?? '' }
}

const isInt = (s: string, min: number, max: number): boolean => /^\d+$/.test(s.trim()) && Number(s) >= min && Number(s) <= max

function checkUrl(e: FormErrors, field: string, v: string, required: boolean): void {
  const s = v.trim()
  if (!s) {
    if (required) e[field] = 'urlRequired'
    return
  }
  let ok = false
  try {
    const u = new URL(s)
    ok = (u.protocol === 'http:' || u.protocol === 'https:') && !!u.host && !u.username && !/\s/.test(s) && s.length <= PROVIDER_LIMITS.url
  } catch {
    ok = false
  }
  if (!ok) e[field] = 'urlInvalid'
}

function checkSchedule(e: FormErrors, f: ScheduleForm): void {
  if (!isInt(f.priority, 0, PROVIDER_LIMITS.priority)) e.priority = 'priorityInvalid'
  if (!isInt(f.concurrency, 1, PROVIDER_LIMITS.concurrency)) e.concurrency = 'concurrencyInvalid'
  if (f.load_factor.trim() && !isInt(f.load_factor, 0, PROVIDER_LIMITS.loadFactor)) e.load_factor = 'loadFactorInvalid'
}

function checkModel(e: FormErrors, prefix: string, m: ModelRow, platform: string, seen: Set<string>): void {
  const code = m.code.trim().toLowerCase()
  const up = m.upstream.trim()
  if (!up) e[`${prefix}.upstream`] = 'upstreamRequired'
  else if (/[\s*]/.test(up) || up.length > PROVIDER_LIMITS.upstream) e[`${prefix}.upstream`] = 'upstreamInvalid'
  if (!code) e[`${prefix}.code`] = 'codeRequired'
  else if (!CODE_RE.test(code) || (platform === 'gemini' && code.includes('/'))) e[`${prefix}.code`] = 'codeInvalid'
  else if (seen.has(code)) e[`${prefix}.code`] = 'codeTwice'
  seen.add(code)
  if (m.context_window.trim() && !isInt(m.context_window, 0, PROVIDER_LIMITS.contextWindow)) e[`${prefix}.context_window`] = 'contextInvalid'
}

function checkName(e: FormErrors, name: string): void {
  if (!name.trim()) e.name = 'nameRequired'
  else if (name.trim().length > PROVIDER_LIMITS.name) e.name = 'nameTooLong'
}

function checkKey(e: FormErrors, key: string, required: boolean): void {
  if (!key.trim()) {
    if (required) e.api_key = 'apiKeyRequired'
  } else if (/\s/.test(key.trim()) || key.trim().length > PROVIDER_LIMITS.apiKey) e.api_key = 'apiKeyInvalid'
}

export function validateSelfHosted(f: SelfHostedForm, editing: boolean): FormErrors {
  const e: FormErrors = {}
  checkName(e, f.name)
  checkModel(e, 'models.0', f.model, f.platform, new Set())
  checkUrl(e, 'base_url', f.base_url, true)
  checkKey(e, f.api_key, !editing)
  checkUrl(e, 'metrics_url', f.metrics_url, false)
  checkSchedule(e, f)
  return e
}

/** Step 1 (where to connect), step 2 (models), step 3 (scheduling): the errors of one step. */
export function validateVendorStep(f: VendorForm, step: 1 | 2 | 3, editing: boolean, platform: string): FormErrors {
  const e: FormErrors = {}
  if (step === 1) {
    if (!f.preset) e.preset = 'presetRequired'
    checkName(e, f.name)
    checkUrl(e, 'base_url', f.base_url, true)
    checkKey(e, f.api_key, !editing)
  } else if (step === 2) {
    const picked = f.models.filter((m) => m.on)
    if (picked.length === 0) e.models = 'modelsRequired'
    else if (picked.length > PROVIDER_LIMITS.models) e.models = 'modelsTooMany'
    const seen = new Set<string>()
    f.models.forEach((m, i) => {
      if (m.on) checkModel(e, `models.${i}`, m, platform, seen)
    })
  } else checkSchedule(e, f)
  return e
}

export function validateVendor(f: VendorForm, editing: boolean, platform: string): FormErrors {
  return { ...validateVendorStep(f, 1, editing, platform), ...validateVendorStep(f, 2, editing, platform), ...validateVendorStep(f, 3, editing, platform) }
}

/** Which step a field belongs to (a server refusal opens that step). */
export const stepOf = (field: string): 1 | 2 | 3 => (field.startsWith('models') ? 2 : ['priority', 'concurrency', 'load_factor'].includes(field) ? 3 : 1)

const modelBody = (m: ModelRow) => ({ code: m.code.trim().toLowerCase(), upstream: m.upstream.trim(), model_type: m.model_type, context_window: m.context_window.trim() ? Number(m.context_window) : 0 })
const scheduleBody = (f: ScheduleForm) => ({ priority: Number(f.priority), concurrency: Number(f.concurrency), load_factor: f.load_factor.trim() ? Number(f.load_factor) : 0 })

export function selfHostedCreate(f: SelfHostedForm): CreateProviderBody {
  return {
    kind: 'self_hosted',
    name: f.name.trim(),
    platform: f.platform,
    base_url: f.base_url.trim(),
    api_key: f.api_key.trim(),
    metrics_url: f.metrics_url.trim(),
    models: [modelBody(f.model)],
    ...scheduleBody(f)
  }
}

export function selfHostedUpdate(f: SelfHostedForm): UpdateProviderBody {
  const { kind: _k, platform: _p, api_key, ...rest } = selfHostedCreate(f)
  void _k
  void _p
  return { ...rest, ...(api_key ? { api_key } : {}) }
}

/** The models sent, in the rows' order. A server field `models.N` names the N-th model SENT. */
const picked = (f: VendorForm): ModelRow[] => f.models.filter((m) => m.on)

/** The row of the N-th model sent, -1 if there is none. */
export function sentIndexToRow(f: VendorForm, n: number): number {
  let k = -1
  for (let i = 0; i < f.models.length; i++) {
    if (f.models[i].on) k++
    if (k === n) return i
  }
  return -1
}

export function vendorCreate(f: VendorForm): CreateProviderBody {
  const target = vendorTarget(f)
  return {
    kind: 'vendor',
    name: f.name.trim(),
    ...target,
    base_url: f.base_url.trim(),
    api_key: f.api_key.trim(),
    models: picked(f).map(modelBody),
    ...scheduleBody(f),
    ...(f.create_drafts ? { create_drafts: true } : {})
  }
}

export function vendorUpdate(f: VendorForm, stored: ProviderItem): UpdateProviderBody {
  const { platform: _p, ...target } = vendorTarget(f, stored)
  void _p
  const key = f.api_key.trim()
  return { name: f.name.trim(), ...target, base_url: f.base_url.trim(), ...(key ? { api_key: key } : {}), models: picked(f).map(modelBody), ...scheduleBody(f) }
}

export const scheduleFrom = (p: ProviderItem): ScheduleForm => scheduleOf(p)
export const scheduleUpdate = (f: ScheduleForm): UpdateProviderBody => scheduleBody(f)
export function validateSchedule(f: ScheduleForm): FormErrors {
  const e: FormErrors = {}
  checkSchedule(e, f)
  return e
}

/** A server field of a vendor create or update, made the form's own (models.N counts the picked rows). */
export function vendorField(f: VendorForm, field: string): string {
  const m = /^models\.(\d+)\.(.+)$/.exec(field)
  if (!m) return field
  const row = sentIndexToRow(f, Number(m[1]))
  return row === -1 ? 'models' : `models.${row}.${m[2]}`
}

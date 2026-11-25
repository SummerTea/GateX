import { describe, expect, it } from 'vitest'
import type { ProviderAccount } from '@/api/accounts'
import { blankForm, buildModelMapping, createBody, defaultGroupFor, formFromAccount, restrictionCounts, isFullForm, unbindsAllGroups, updateBody, validateForm } from '../providers/providerForm'
import { hasClearable, modelLimits, runtimeOf } from '../providers/providerStatus'

const account = (patch: Partial<ProviderAccount> = {}): ProviderAccount => ({
  id: 1,
  name: 'openai-main',
  notes: null,
  platform: 'openai',
  type: 'apikey',
  credentials: {
    base_url: 'https://api.openai.com',
    model_mapping: { 'gpt-5': 'gpt-5', 'gpt-4o': 'gpt-4o-2024-08-06' },
    custom_error_codes_enabled: true,
    custom_error_codes: [429, 503],
    pool_mode: true,
    header_overrides: { 'x-team': 'gatex' }
  },
  credentials_status: { has_api_key: true },
  extra: { openai_responses_mode: 'force_responses', images_url_to_b64_json: true },
  concurrency: 10,
  load_factor: 20,
  priority: 1,
  status: 'active',
  error_message: null,
  last_used_at: null,
  schedulable: true,
  rate_limit_reset_at: null,
  overload_until: null,
  temp_unschedulable_until: null,
  temp_unschedulable_reason: null,
  group_ids: [2],
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  ...patch
})

describe('updateBody sends only what changed', () => {
  it('an untouched form is an empty body', () => {
    const a = account()
    expect(updateBody(a, formFromAccount(a), true)).toEqual({})
  })

  it('a rename is only the name: no credentials, no extra, no group_ids', () => {
    const a = account()
    const f = { ...formFromAccount(a), name: ' renamed ' }
    expect(updateBody(a, f, true)).toEqual({ name: 'renamed' })
  })

  it('a changed base_url carries the account\'s own credentials spread, the key untouched (blank = keep)', () => {
    const a = account()
    const body = updateBody(a, { ...formFromAccount(a), baseUrl: 'https://proxy.example.com' }, true)
    expect(Object.keys(body)).toEqual(['credentials'])
    expect(body.credentials).toEqual({ ...a.credentials, base_url: 'https://proxy.example.com' })
    expect(body.credentials).not.toHaveProperty('api_key')
  })

  it('a new key is sent, and only a typed one', () => {
    const a = account()
    expect(updateBody(a, { ...formFromAccount(a), apiKey: '  sk-new  ' }, true).credentials).toMatchObject({ api_key: 'sk-new', pool_mode: true })
    expect(updateBody(a, { ...formFromAccount(a), apiKey: '   ' }, true)).toEqual({})
  })

  it('the model restriction is edited as a whole: both kinds survive an edit that shows one', () => {
    const a = account({ credentials: { base_url: 'https://api.openai.com', model_mapping: { 'gpt-5': 'gpt-5', 'a-*': 'b' } } })
    const f = formFromAccount(a)
    expect(f.mode).toBe('whitelist') // an identity entry is present
    f.allowed.push('gpt-5-mini')
    expect((updateBody(a, f, true).credentials as { model_mapping: unknown }).model_mapping).toEqual({ 'gpt-5': 'gpt-5', 'gpt-5-mini': 'gpt-5-mini', 'a-*': 'b' })
  })

  it('clearing the restriction or the error codes deletes the keys, nothing else', () => {
    const a = account()
    const f = formFromAccount(a)
    f.allowed = []
    f.mappings = []
    f.errorCodesOn = false
    const c = updateBody(a, f, true).credentials!
    expect(c).not.toHaveProperty('model_mapping')
    expect(c).not.toHaveProperty('custom_error_codes_enabled')
    expect(c).not.toHaveProperty('custom_error_codes')
    expect(c).toMatchObject({ pool_mode: true, header_overrides: { 'x-team': 'gatex' }, base_url: 'https://api.openai.com' })
  })

  it('an error code list in another order is not a change', () => {
    const a = account()
    expect(updateBody(a, { ...formFromAccount(a), errorCodes: [503, 429] }, true)).toEqual({})
  })

  it('extra is sent only when the responses mode changed: the detail\'s extra spread plus that key; auto removes it', () => {
    const a = account()
    expect(updateBody(a, { ...formFromAccount(a), responsesMode: 'force_chat_completions' }, true).extra).toEqual({ openai_responses_mode: 'force_chat_completions', images_url_to_b64_json: true })
    const auto = updateBody(a, { ...formFromAccount(a), responsesMode: 'auto' }, true).extra!
    expect(auto).toEqual({ images_url_to_b64_json: true })
    expect(auto).not.toHaveProperty('openai_responses_mode')
    // Not an openai account: the mode is not a thing there.
    const anth = account({ platform: 'anthropic', extra: { x: 1 } })
    expect(updateBody(anth, { ...formFromAccount(anth), responsesMode: 'force_responses' }, true)).toEqual({})
  })

  it('the extra spread keeps every key the server would delete (model limits, usage samples, probes) and drops only the server-managed ones it re-adds itself', () => {
    const a = account({
      extra: {
        openai_responses_mode: 'force_responses',
        openai_responses_supported: true,
        images_url_to_b64_json: true,
        model_rate_limits: { m: { rate_limit_reset_at: '2026-11-24T00:00:00Z' } },
        quota_used: 3,
        codex_primary_used_percent: 40,
        passive_usage_7d_utilization: 0.2,
        upstream_billing_probe: { status: 'ok' },
        codex_fingerprint_seed: 'abc'
      }
    })
    const limits = { m: { rate_limit_reset_at: '2026-11-24T00:00:00Z' } }
    expect(updateBody(a, { ...formFromAccount(a), responsesMode: 'auto' }, true).extra).toEqual({
      openai_responses_supported: true,
      images_url_to_b64_json: true,
      model_rate_limits: limits,
      codex_primary_used_percent: 40,
      passive_usage_7d_utilization: 0.2
    })
  })

  it('a model restriction entry the form cannot express does not make an unrelated save rewrite the credentials', () => {
    const a = account({ credentials: { base_url: 'https://api.openai.com', model_mapping: { 'gpt-*': 'gpt-*', ok: 'ok' } } })
    expect(updateBody(a, { ...formFromAccount(a), name: 'r' }, true)).toEqual({ name: 'r' })
  })

  it('group_ids only when the set changed (order is not a change); emptying it is [] and is flagged', () => {
    const a = account({ group_ids: [2, 3] })
    expect(updateBody(a, { ...formFromAccount(a), groupIds: [3, 2] }, true)).toEqual({})
    const body = updateBody(a, { ...formFromAccount(a), groupIds: [] }, true)
    expect(body).toEqual({ group_ids: [] })
    expect(unbindsAllGroups(a, body)).toBe(true)
    expect(unbindsAllGroups(account({ group_ids: [] }), { group_ids: [] })).toBe(false)
  })

  it('load factor: cleared sends 0, an account that had none sends nothing for a blank', () => {
    const a = account()
    expect(updateBody(a, { ...formFromAccount(a), loadFactor: '' }, true)).toEqual({ load_factor: 0 })
    const none = account({ load_factor: null })
    expect(updateBody(none, formFromAccount(none), true)).toEqual({})
    expect(updateBody(none, { ...formFromAccount(none), loadFactor: '5' }, true)).toEqual({ load_factor: 5 })
  })

  it('the scheduling-only form never carries credentials or extra, whatever the form holds', () => {
    const a = account({ platform: 'kimi', credentials: { base_url: 'https://api.kimi.com/coding', account_mode: 'coding' } })
    const f = { ...formFromAccount(a), name: 'k', baseUrl: 'https://evil', apiKey: 'sk-1', responsesMode: 'force_responses' as const, priority: '9' }
    expect(updateBody(a, f, false)).toEqual({ name: 'k', priority: 9 })
  })

  it('status and notes', () => {
    const a = account({ notes: 'x' })
    expect(updateBody(a, { ...formFromAccount(a), status: 'inactive', notes: '' }, true)).toEqual({ status: 'inactive', notes: '' })
  })
})

describe('createBody', () => {
  const filled = () => ({ ...blankForm('openai'), name: ' n ', apiKey: ' sk-1 ', groupIds: [2] })

  it('always sends group_ids, the default base url and the type', () => {
    expect(createBody(filled())).toEqual({ name: 'n', platform: 'openai', type: 'apikey', credentials: { base_url: 'https://api.openai.com', api_key: 'sk-1' }, concurrency: 10, priority: 1, group_ids: [2] })
    expect(createBody({ ...filled(), groupIds: [] }).group_ids).toEqual([])
  })

  it('uses only the chosen restriction mode; error codes and the responses mode only when set', () => {
    const f = { ...filled(), allowed: ['gpt-5'], mappings: [{ from: 'a', to: 'b' }], mode: 'mapping' as const, errorCodesOn: true, errorCodes: [429], responsesMode: 'force_responses' as const, loadFactor: '4', notes: ' hi ' }
    expect(createBody(f)).toMatchObject({ credentials: { model_mapping: { a: 'b' }, custom_error_codes_enabled: true, custom_error_codes: [429] }, extra: { openai_responses_mode: 'force_responses' }, load_factor: 4, notes: 'hi' })
    expect(createBody({ ...f, platform: 'anthropic' })).not.toHaveProperty('extra')
  })

  it('a Gemini key on the official address carries the AI Studio tier; another address does not', () => {
    expect(createBody({ ...filled(), platform: 'gemini', baseUrl: '' }).credentials.tier_id).toBe('aistudio_free')
    expect(createBody({ ...filled(), platform: 'gemini', baseUrl: '', geminiTier: 'aistudio_paid' }).credentials.tier_id).toBe('aistudio_paid')
    expect(createBody({ ...filled(), platform: 'gemini', baseUrl: 'https://proxy.example.com' }).credentials).not.toHaveProperty('tier_id')
    expect(createBody(filled()).credentials).not.toHaveProperty('tier_id')
  })

  it('a blank base url is the platform default', () => {
    expect(createBody({ ...filled(), platform: 'gemini', baseUrl: ' ' }).credentials.base_url).toBe('https://generativelanguage.googleapis.com')
  })
})

describe('restrictionCounts', () => {
  it('counts the entries of each side; an incomplete mapping row counts, an untouched one does not', () => {
    expect(restrictionCounts(blankForm())).toEqual({ whitelist: 0, mapping: 0 })
    const f = { ...blankForm(), allowed: ['a', 'b'], mappings: [{ from: 'x', to: 'y' }, { from: 'p', to: '' }, { from: '', to: 'q' }, { from: ' ', to: '' }, { from: '', to: '' }] }
    expect(restrictionCounts(f)).toEqual({ whitelist: 2, mapping: 3 })
  })
})

describe('defaultGroupFor', () => {
  it('is the group named <platform>-default of that platform, if any', () => {
    const groups = [{ id: 1, name: 'anthropic-default', platform: 'anthropic' }, { id: 2, name: 'openai-default', platform: 'openai' }, { id: 3, name: 'openai-default', platform: 'anthropic' }]
    expect(defaultGroupFor(groups, 'openai')?.id).toBe(2)
    expect(defaultGroupFor(groups, 'gemini')).toBeUndefined()
  })
})

describe('buildModelMapping', () => {
  it('whitelist skips wildcards; mapping needs both sides; combined keeps both', () => {
    const f = { ...blankForm(), allowed: ['a', 'b*', ' c '], mappings: [{ from: 'x-*', to: 'y' }, { from: '', to: 'z' }, { from: 'p', to: 'q*' }] }
    expect(buildModelMapping({ ...f, mode: 'whitelist' }, false)).toEqual({ a: 'a', c: 'c' })
    expect(buildModelMapping({ ...f, mode: 'mapping' }, false)).toEqual({ 'x-*': 'y' })
    expect(buildModelMapping(f, true)).toEqual({ a: 'a', c: 'c', 'x-*': 'y' })
    expect(buildModelMapping(blankForm(), true)).toBeNull()
  })
})

describe('validateForm', () => {
  const ok = { ...blankForm('openai'), name: 'n', apiKey: 'k' }
  const opts = { full: true, creating: true, hasStoredKey: false, before: null }

  it('a valid form has no errors', () => {
    expect(validateForm(ok, opts)).toEqual({})
  })

  it('name, key (create), numbers, base url, wildcard rules, error codes', () => {
    expect(validateForm({ ...ok, name: ' ' }, opts)).toEqual({ name: 'nameRequired' })
    expect(validateForm({ ...ok, apiKey: '' }, opts)).toEqual({ apiKey: 'apiKeyRequired' })
    expect(validateForm({ ...ok, baseUrl: 'ftp://x' }, opts)).toEqual({ baseUrl: 'baseUrlInvalid' })
    expect(validateForm({ ...ok, loadFactor: '10001' }, opts)).toEqual({ loadFactor: 'loadFactorInvalid' })
    expect(validateForm({ ...ok, loadFactor: '10000' }, opts)).toEqual({})
    expect(validateForm({ ...ok, priority: '0', concurrency: '1.5', loadFactor: '0' }, opts)).toEqual({ priority: 'priorityInvalid', concurrency: 'concurrencyInvalid', loadFactor: 'loadFactorInvalid' })
    expect(validateForm({ ...ok, allowed: ['a*'] }, opts)).toEqual({ allowed: 'allowedWildcard' })
    expect(validateForm({ ...ok, mode: 'mapping', mappings: [{ from: 'a', to: '' }] }, opts)).toEqual({ mappings: 'mappingIncomplete' })
    expect(validateForm({ ...ok, mode: 'mapping', mappings: [{ from: 'a*b', to: 'c' }] }, opts)).toEqual({ mappings: 'mappingFromWildcard' })
    expect(validateForm({ ...ok, mode: 'mapping', mappings: [{ from: 'a', to: 'c*' }] }, opts)).toEqual({ mappings: 'mappingToWildcard' })
    expect(validateForm({ ...ok, errorCodesOn: true }, opts)).toEqual({ errorCodes: 'errorCodesEmpty' })
  })

  const stored = (patch: Partial<ProviderAccount> = {}) => account({ credentials: { base_url: 'https://api.openai.com' }, extra: {}, ...patch })
  const edit = (a: ProviderAccount, f: ReturnType<typeof formFromAccount>, hasStoredKey = true) => validateForm(f, { full: true, creating: false, hasStoredKey, before: formFromAccount(a) })

  it('a blank key on edit is allowed only when the account has one stored, and only matters when credentials are sent', () => {
    const a = stored()
    const f = { ...formFromAccount(a), baseUrl: 'https://proxy.example.com' }
    expect(edit(a, f, true)).toEqual({})
    expect(edit(a, f, false)).toEqual({ apiKey: 'apiKeyRequired' })
    // A rename sends no credentials: an account that has no key stored can still be renamed.
    expect(edit(a, { ...formFromAccount(a), name: 'renamed' }, false)).toEqual({})
  })

  it('an edit checks only what changed: stored values the form would refuse never block an unrelated save', () => {
    const a = stored({ priority: 0, concurrency: 0, credentials: { base_url: 'ftp://legacy', custom_error_codes_enabled: true, custom_error_codes: [], model_mapping: { 'gpt-*': 'gpt-*' } } })
    const f = formFromAccount(a)
    expect(f.errorCodesOn).toBe(true)
    expect(edit(a, { ...f, name: 'renamed' }, false)).toEqual({})
    expect(edit(a, { ...f, notes: 'hi', status: 'inactive' }, true)).toEqual({})
    // The moment such a field is touched it is checked.
    expect(edit(a, { ...f, priority: '0', concurrency: '3' }, true)).toEqual({})
    expect(edit(a, { ...f, priority: '-1' }, true)).toEqual({ priority: 'priorityInvalid' })
    expect(edit(a, { ...f, baseUrl: 'ftp://other' }, true)).toEqual({ baseUrl: 'baseUrlInvalid' })
    expect(edit(a, { ...f, allowed: [...f.allowed, 'b*'] }, true)).toEqual({ allowed: 'allowedWildcard' })
    expect(edit(a, { ...f, errorCodes: [], errorCodesOn: true, name: 'x' }, true)).toEqual({})
    expect(edit(a, { ...f, errorCodesOn: false }, true)).toEqual({})
    expect(edit(a, { ...f, errorCodesOn: true, errorCodes: [], baseUrl: 'https://ok.example.com' }, true)).toEqual({})
  })

  it('the scheduling-only form checks only its own fields', () => {
    expect(validateForm({ ...ok, apiKey: '', baseUrl: 'junk', errorCodesOn: true }, { full: false, creating: false, hasStoredKey: false, before: null })).toEqual({})
  })
})

describe('what the form can edit', () => {
  it('only apikey accounts of anthropic, openai and gemini get the credentials form', () => {
    expect(isFullForm({ platform: 'openai', type: 'apikey' })).toBe(true)
    expect(isFullForm({ platform: 'gemini', type: 'apikey' })).toBe(true)
    expect(isFullForm({ platform: 'anthropic', type: 'oauth' })).toBe(false)
    expect(isFullForm({ platform: 'kimi', type: 'apikey' })).toBe(false)
  })
})

describe('runtime state', () => {
  const now = Date.parse('2026-11-23T12:00:00Z')
  const future = '2026-11-23T13:00:00Z'
  const past = '2026-11-23T11:00:00Z'

  it('one state, in order: error, rate limit, overload, temporary pause, stopped, over quota, paused, active', () => {
    expect(runtimeOf(account({ status: 'error', rate_limit_reset_at: future }), now).kind).toBe('error')
    expect(runtimeOf(account({ rate_limit_reset_at: future, overload_until: future }), now)).toEqual({ kind: 'rate_limited', until: future })
    expect(runtimeOf(account({ overload_until: future }), now).kind).toBe('overloaded')
    expect(runtimeOf(account({ temp_unschedulable_until: future }), now).kind).toBe('temp_unschedulable')
    expect(runtimeOf(account({ status: 'inactive' }), now).kind).toBe('inactive')
    expect(runtimeOf(account({ quota_limit: 5, quota_used: 5 }), now).kind).toBe('quota_exceeded')
    expect(runtimeOf(account({ schedulable: false }), now).kind).toBe('paused')
    expect(runtimeOf(account(), now).kind).toBe('active')
  })

  it('a limit in the past is over', () => {
    expect(runtimeOf(account({ rate_limit_reset_at: past, overload_until: past, temp_unschedulable_until: past }), now).kind).toBe('active')
    expect(hasClearable(account({ rate_limit_reset_at: past }), now)).toBe(false)
  })

  it('model limits still running count as something to clear', () => {
    const a = account({ extra: { model_rate_limits: { m1: { rate_limit_reset_at: future }, m2: { rate_limit_reset_at: past } } } })
    expect(modelLimits(a, now)).toEqual([{ model: 'm1', until: future }])
    expect(hasClearable(a, now)).toBe(true)
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAccountError, createAccount, getAccount, isMixedChannelWarning, listAccountModels, listAccounts, streamAccountTest, updateAccount, type AccountTestEvent } from '../accounts'
import { COMPLIANCE_REQUIRED, http, noteComplianceRequired, setHttpHooks } from '../http'
import { addMockDefaultGroup, mockAccountRecord, mockAccountTestCalls, patchMockAccount, setMockAccountTest } from '../mock/accountsData'
import { loginAs } from '@/views/keys/__tests__/helpers'

/** The mock must behave like upstream where the page depends on it (docs/gatex/providers-routing-notes.md). */
describe('mock /admin/accounts matches the upstream handlers', () => {
  beforeEach(async () => {
    await loginAs('admin@gatex.dev')
  })

  const fails = async (p: Promise<unknown>, status: number) => {
    const e = (await p.then(() => null, (x: unknown) => x)) as { status: number } | null
    expect(e?.status).toBe(status)
    return e
  }

  it('answers are redacted: no api_key anywhere, credentials_status says it is stored', async () => {
    const a = await getAccount(1)
    expect(JSON.stringify(a)).not.toContain('sk-mock-openai-secret')
    expect(a.credentials).not.toHaveProperty('api_key')
    expect(a.credentials_status).toEqual({ has_api_key: true })
    const listed = await listAccounts({ page: 1, page_size: 50 })
    expect(JSON.stringify(listed)).not.toMatch(/secret/)
  })

  it('a platform administrator only', async () => {
    await loginAs('bob@gatex.dev')
    await fails(listAccounts({ page: 1, page_size: 20 }), 403)
  })

  it('PUT credentials with only base_url DELETES the other non-sensitive keys and keeps the sensitive one', async () => {
    await updateAccount(1, { credentials: { base_url: 'https://proxy.example.com' } })
    const r = mockAccountRecord(1)!
    expect(r.credentials.base_url).toBe('https://proxy.example.com')
    expect(r.credentials).not.toHaveProperty('model_mapping')
    expect(r.credentials).not.toHaveProperty('custom_error_codes')
    expect(r.credentials).not.toHaveProperty('pool_mode')
    expect(r.credentials.api_key).toBe('sk-mock-openai-secret-0000000000')
  })

  it('PUT extra replaces it as a whole: {} drops openai_responses_mode and the probe result; only the server\'s managed keys (quota usage...) survive', async () => {
    patchMockAccount(1, { extra: { ...mockAccountRecord(1)!.extra, quota_used: 3 } })
    await updateAccount(1, { extra: {} })
    const r = mockAccountRecord(1)!
    expect(r.extra).not.toHaveProperty('openai_responses_mode')
    expect(r.extra).not.toHaveProperty('images_url_to_b64_json')
    expect(r.extra).not.toHaveProperty('openai_responses_supported')
    expect(r.extra.quota_used).toBe(3)
  })

  it('credentials_status is omitted when nothing secret is stored', async () => {
    patchMockAccount(2, { credentials: { base_url: 'https://api.anthropic.com' } })
    expect(await getAccount(2)).not.toHaveProperty('credentials_status')
  })

  it('PUT group_ids: [] unbinds every group; leaving it out changes nothing', async () => {
    await updateAccount(1, { name: 'renamed' })
    expect(mockAccountRecord(1)!.group_ids).toEqual([2])
    await updateAccount(1, { group_ids: [] })
    expect(mockAccountRecord(1)!.group_ids).toEqual([])
    expect((await getAccount(1)).groups).toEqual([])
  })

  it('PUT load_factor <= 0 clears it; scalars not sent stay', async () => {
    expect(mockAccountRecord(1)!.load_factor).toBe(20)
    await updateAccount(1, { priority: 7 })
    expect(mockAccountRecord(1)).toMatchObject({ load_factor: 20, priority: 7, concurrency: 10, name: 'openai-main' })
    await updateAccount(1, { load_factor: 0 })
    expect(mockAccountRecord(1)!.load_factor).toBeNull()
  })

  it('create with no groups (absent OR []) binds the active <platform>-default group by name, if there is one; else nothing (admin_account.go:499-512)', async () => {
    const make = (name: string, platform: string, group_ids?: number[]) =>
      createAccount({ name, platform, type: 'apikey', credentials: { base_url: 'https://x.example.com', api_key: 'sk-x' }, group_ids: group_ids as number[] })
    // The seed has no default group (like the walk environment): nothing is bound, whatever is sent.
    expect(mockAccountRecord((await make('a', 'openai')).id)!.group_ids).toEqual([])
    expect(mockAccountRecord((await make('b', 'openai', [])).id)!.group_ids).toEqual([])
    const dflt = addMockDefaultGroup('openai')
    expect(mockAccountRecord((await make('c', 'openai')).id)!.group_ids).toEqual([dflt])
    expect(mockAccountRecord((await make('d', 'openai', [])).id)!.group_ids).toEqual([dflt])
    // An explicit group is respected; another platform has no default.
    expect(mockAccountRecord((await make('e', 'openai', [2])).id)!.group_ids).toEqual([2])
    expect(mockAccountRecord((await make('f', 'gemini', [])).id)!.group_ids).toEqual([])
  })

  it('409 mixed channel: a body with `error` and no code/reason; confirm_mixed_channel_risk lets it through', async () => {
    // Group 1 holds antigravity-main: an Anthropic account joining it mixes channels.
    const body = { name: 'mixed', platform: 'anthropic', type: 'apikey' as const, credentials: { base_url: 'https://api.anthropic.com', api_key: 'sk-z' }, group_ids: [1] }
    const e = await fails(createAccount(body), 409)
    expect(isMixedChannelWarning(e)).toBe(true)
    expect((e as { code?: unknown }).code).toBeUndefined()
    expect(isMixedChannelWarning({ status: 409, code: 409, reason: 'GATEX_X', message: 'mixed_channel_warning' })).toBe(false)
    const ok = await createAccount({ ...body, confirm_mixed_channel_risk: true })
    expect(mockAccountRecord(ok.id)!.group_ids).toEqual([1])
    // An update that sets the groups: same rule, and a refused update changed nothing (not even the name sent with it).
    const e2 = await fails(updateAccount(2, { name: 'refused', group_ids: [1] }), 409)
    expect(isMixedChannelWarning(e2)).toBe(true)
    expect(mockAccountRecord(2)!.name).toBe('anthropic-pool')
    // Another channel's group: nothing to warn about.
    await updateAccount(3, { group_ids: [1] })
    expect(mockAccountRecord(3)!.group_ids).toEqual([1])
  })

  it('clear-error clears the error state, the limits and the model limits', async () => {
    const a = await clearAccountError(7)
    expect(a).toMatchObject({ status: 'active', error_message: '' })
    expect(mockAccountRecord(7)!.extra).not.toHaveProperty('model_rate_limits')
    const limited = await clearAccountError(6)
    expect(limited.rate_limit_reset_at).toBeNull()
  })

  it('models: the mapping keys when the account has a mapping, else the platform list', async () => {
    expect((await listAccountModels(1)).map((m) => m.id)).toEqual(['gpt-5', 'gpt-4o'])
    expect((await listAccountModels(3)).map((m) => m.id)).toEqual(['gemini-2.5-pro', 'gemini-2.5-flash'])
  })

  it('lite=1 keeps group_ids and drops the groups objects; page_size 1000 and group=<id> work', async () => {
    const lite = (await http.get<{ items: Array<Record<string, unknown>> }>('/admin/accounts', { params: { page: 1, page_size: 1000, group: '2', lite: '1' } })).data
    expect(lite.items.map((a) => a.name)).toEqual(['openai-limited', 'openai-main'])
    expect(lite.items[0].group_ids).toEqual([2])
    expect(lite.items[0]).not.toHaveProperty('groups')
    expect((await listAccounts({ page: 1, page_size: 1000, group: '2' })).items[0].groups).toHaveLength(1)
  })

  it('list: sort, status (runtime) and group filters', async () => {
    const byPriority = await listAccounts({ page: 1, page_size: 50, sort_by: 'priority', sort_order: 'desc' })
    expect(byPriority.items[0].name).toBe('anthropic-pool')
    expect((await listAccounts({ page: 1, page_size: 50, status: 'rate_limited' })).items.map((a) => a.name)).toEqual(['openai-limited'])
    expect((await listAccounts({ page: 1, page_size: 50, status: 'unschedulable' })).items.map((a) => a.name)).toEqual(['gemini-labs'])
    expect((await listAccounts({ page: 1, page_size: 50, group: 'ungrouped' })).items.map((a) => a.name)).toEqual(['kimi-coding'])
    expect((await listAccounts({ page: 2, page_size: 3 })).items.map((a) => a.name)).toEqual(['claude-max-oauth', 'gemini-labs', 'kimi-coding'])
  })
})

describe('mock POST /admin/accounts/:id/test (SSE, HTTP 200 whatever the verdict)', () => {
  beforeEach(async () => {
    await loginAs('admin@gatex.dev')
  })

  const run = async (id: number) => {
    const events: AccountTestEvent[] = []
    await streamAccountTest(id, { model_id: 'gpt-5' }, (e) => events.push(e))
    return events
  }

  it('success: test_start, content pieces, test_complete{success:true}; the stream is cut mid-line and reassembled', async () => {
    const events = await run(1)
    expect(events.map((e) => e.type)).toEqual(['test_start', 'status', 'content', 'content', 'content', 'test_complete'])
    expect(events.filter((e) => e.type === 'content').map((e) => e.text).join('')).toBe('你好，这是一次连通性测试。')
    expect(events.at(-1)).toMatchObject({ success: true })
    expect(mockAccountTestCalls()[0]).toMatchObject({ id: 1, body: { model_id: 'gpt-5' } })
  })

  it('failure is still a resolved stream: an `error` event and no test_complete', async () => {
    setMockAccountTest({ outcome: 'error', error: 'API returned 401' }, 1)
    const events = await run(1)
    expect(events.map((e) => e.type)).toEqual(['test_start', 'status', 'error'])
    expect(events.at(-1)).toMatchObject({ error: 'API returned 401' })
  })

  it('a missing account is reported inside the stream: HTTP 200 and an `error` event (the real service)', async () => {
    expect(await run(999)).toEqual([{ type: 'error', error: 'Account not found' }])
  })

  it('a request that is refused before any stream rejects with the status and message', async () => {
    setMockAccountTest({ refuse: 500 }, 1)
    const e = (await run(1).then(() => null, (x: unknown) => x)) as { status: number; message: string }
    expect(e).toMatchObject({ status: 500, message: 'refused' })
  })

  it('a 401 is answered like any other request: refresh the token once, send again with the new one', async () => {
    const fresh = localStorage.getItem('auth_token')!
    // The access token expired (the mock reads the last segment as the expiry time).
    localStorage.setItem('auth_token', fresh.replace(/\.\d+$/, '.1'))
    const events = await run(1)
    expect(events.at(-1)).toMatchObject({ type: 'test_complete', success: true })
    const calls = mockAccountTestCalls()
    expect(calls).toHaveLength(1)
    expect(calls[0].authorization).toBe(`Bearer ${localStorage.getItem('auth_token')}`)
    expect(calls[0].authorization).not.toBe(`Bearer ${fresh.replace(/\.\d+$/, '.1')}`)
  })

  it('a 401 that cannot be recovered ends the session through the same hook and does not replay', async () => {
    const lost = vi.fn()
    setHttpHooks({ getEpoch: () => 0, onGatexSessionInvalid: () => {}, recoverUpstreamSession: async () => false, onUpstreamSessionLost: lost })
    localStorage.setItem('auth_token', localStorage.getItem('auth_token')!.replace(/\.\d+$/, '.1'))
    localStorage.removeItem('refresh_token')
    const e = (await run(1).then(() => null, (x: unknown) => x)) as { status: number; code: string }
    expect(e).toMatchObject({ status: 401, code: 'TOKEN_REFRESH_FAILED' })
    expect(lost).toHaveBeenCalledTimes(1)
    expect(mockAccountTestCalls()).toHaveLength(0)
  })

  it('a team switch during the refresh: the old request is never replayed with the new token', async () => {
    // The identity epoch is 0 when the request is created and 1 by the time its 401 is handled.
    let reads = 0
    setHttpHooks({ getEpoch: () => (reads++ === 0 ? 0 : 1), onGatexSessionInvalid: () => {}, recoverUpstreamSession: async () => true, onUpstreamSessionLost: () => {} })
    localStorage.setItem('auth_token', localStorage.getItem('auth_token')!.replace(/\.\d+$/, '.1'))
    const e = (await run(1).then(() => null, (x: unknown) => x)) as { status: number; code: string }
    expect(e).toMatchObject({ status: 401, code: 'AUTH_SESSION_CHANGED' })
    expect(mockAccountTestCalls()).toHaveLength(0)
  })

  it('a 423 compliance answer reaches the same hook as an axios request', async () => {
    const needed = vi.fn()
    setHttpHooks({ getEpoch: () => 0, onGatexSessionInvalid: () => {}, recoverUpstreamSession: async () => false, onUpstreamSessionLost: () => {}, onComplianceRequired: needed })
    noteComplianceRequired(423, { code: COMPLIANCE_REQUIRED })
    noteComplianceRequired(423, { code: 'OTHER' })
    noteComplianceRequired(403, { code: COMPLIANCE_REQUIRED })
    expect(needed).toHaveBeenCalledTimes(1)
  })

  it('sends the session token as the bearer', async () => {
    await run(1)
    expect(mockAccountTestCalls()[0].authorization).toMatch(/^Bearer mockat\./)
  })
})

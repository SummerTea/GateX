import { beforeEach, describe, expect, it } from 'vitest'
import { clearAccountError, createAccount, getAccount, isMixedChannelWarning, listAccountModels, listAccounts, streamAccountTest, updateAccount, type AccountTestEvent } from '../accounts'
import { mockAccountRecord, mockAccountTestCalls, setMockAccountTest } from '../mock/accountsData'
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

  it('PUT extra replaces it as a whole: {} drops openai_responses_mode (managed keys survive)', async () => {
    await updateAccount(1, { extra: {} })
    const r = mockAccountRecord(1)!
    expect(r.extra).not.toHaveProperty('openai_responses_mode')
    expect(r.extra).not.toHaveProperty('images_url_to_b64_json')
    expect(r.extra.openai_responses_supported).toBe(true)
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

  it('create without group_ids binds the platform default group; with [] it binds nothing', async () => {
    const a = await createAccount({ name: 'dflt', platform: 'openai', type: 'apikey', credentials: { base_url: 'https://api.openai.com', api_key: 'sk-x' }, group_ids: undefined as unknown as number[] })
    expect(mockAccountRecord(a.id)!.group_ids).toEqual([2])
    const b = await createAccount({ name: 'none', platform: 'openai', type: 'apikey', credentials: { base_url: 'https://api.openai.com', api_key: 'sk-y' }, group_ids: [] })
    expect(mockAccountRecord(b.id)!.group_ids).toEqual([])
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
    const lite = await listAccounts({ page: 1, page_size: 1000, group: '2', lite: '1' })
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

  it('a request that is refused before any stream rejects with the status and message', async () => {
    const e = (await run(999).then(() => null, (x: unknown) => x)) as { status: number; message: string }
    expect(e).toMatchObject({ status: 404, message: 'Account not found' })
  })

  it('sends the session token as the bearer', async () => {
    await run(1)
    expect(mockAccountTestCalls()[0].authorization).toMatch(/^Bearer mockat\./)
  })
})

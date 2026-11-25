import { beforeEach, describe, expect, it } from 'vitest'
import { getRoutingGroup, getSchedulerParams, listGroupAccounts, listRoutingGroups, updateAccountScheduling, updateRoutingGroup } from '../routing'
import { mockAccountRecord, patchMockAccount } from '../mock/accountsData'
import { mockRoutingGroup } from '../mock/routingData'
import { http } from '../http'
import { loginAs } from '@/views/keys/__tests__/helpers'

const fails = async (p: Promise<unknown>, status: number, reason?: string) => {
  const e = (await p.then(() => null, (x: unknown) => x)) as { status: number; reason?: string; message?: string } | null
  expect(e).not.toBeNull()
  expect(e!.status).toBe(status)
  if (reason !== undefined) expect(e!.reason ?? '').toBe(reason)
  return e!
}

beforeEach(async () => {
  await loginAs('admin@gatex.dev')
})

describe('mock group routing matches the upstream handlers', () => {
  it('lists, filters by platform and name, counts the bound accounts', async () => {
    const all = await listRoutingGroups({ page_size: 1000 })
    expect(all.total).toBe(8)
    expect(all.items.find((g) => g.id === 2)!.account_count).toBe(2)
    // omitempty upstream: no accounts, no field
    expect(all.items.find((g) => g.id === 4)).not.toHaveProperty('account_count')
    expect((await listRoutingGroups({ platform: 'openai' })).items.map((g) => g.id)).toEqual([2])
    expect((await listRoutingGroups({ search: ' 备用 ' })).items.map((g) => g.id)).toEqual([4, 7])
  })

  it('a non-administrator is refused', async () => {
    await loginAs('bob@gatex.dev')
    await fails(listRoutingGroups({}), 403, 'FORBIDDEN')
  })

  it('model_routing: null changes nothing, {} clears, an object replaces; the switch keeps the rules', async () => {
    await updateRoutingGroup(2, { model_routing: null as unknown as Record<string, number[]> })
    expect(mockRoutingGroup(2)!.model_routing).toEqual({ 'gpt-5*': [1] })
    await updateRoutingGroup(2, { model_routing_enabled: false })
    expect(mockRoutingGroup(2)).toMatchObject({ model_routing_enabled: false, model_routing: { 'gpt-5*': [1] } })
    await updateRoutingGroup(2, { model_routing: { 'o3*': [6] } })
    expect(mockRoutingGroup(2)!.model_routing).toEqual({ 'o3*': [6] })
    await updateRoutingGroup(2, { model_routing: {} })
    expect(mockRoutingGroup(2)!.model_routing).toEqual({})
    expect((await getRoutingGroup(2)).model_routing).toEqual({})
  })

  it('fields that are not sent stay: the name, the platform and every other setting', async () => {
    const before = mockRoutingGroup(2)!
    await updateRoutingGroup(2, { model_routing_enabled: false })
    expect({ ...mockRoutingGroup(2)!, model_routing_enabled: before.model_routing_enabled }).toEqual(before)
  })

  it('fallback_group_id: <= 0 clears; self, a cycle and a Claude Code only target are refused as plain errors (500, no reason)', async () => {
    await updateRoutingGroup(6, { fallback_group_id: 5 })
    expect(mockRoutingGroup(6)!.fallback_group_id).toBe(5)
    await updateRoutingGroup(6, { fallback_group_id: 0 })
    expect(mockRoutingGroup(6)!.fallback_group_id).toBeNull()

    const self = await fails(updateRoutingGroup(6, { fallback_group_id: 6 }), 500, '')
    expect(self.message).toBe('internal error')
    await fails(updateRoutingGroup(6, { fallback_group_id: 4 }), 500) // 4 falls back to 6
    await fails(updateRoutingGroup(1, { fallback_group_id: 7 }), 500) // 7 is Claude Code only
    await fails(updateRoutingGroup(1, { fallback_group_id: 99 }), 404, 'GROUP_NOT_FOUND')
    expect(mockRoutingGroup(1)!.fallback_group_id).toBeNull()
  })

  it('fallback_group_id_on_invalid_request: anthropic target without a subscription or an invalid fallback of its own', async () => {
    await updateRoutingGroup(1, { fallback_group_id_on_invalid_request: 4 })
    expect(mockRoutingGroup(1)!.fallback_group_id_on_invalid_request).toBe(4)
    await updateRoutingGroup(1, { fallback_group_id_on_invalid_request: 0 })
    expect(mockRoutingGroup(1)!.fallback_group_id_on_invalid_request).toBeNull()
    await fails(updateRoutingGroup(1, { fallback_group_id_on_invalid_request: 2 }), 500) // not anthropic
    await fails(updateRoutingGroup(1, { fallback_group_id_on_invalid_request: 5 }), 500) // subscription
    await fails(updateRoutingGroup(1, { fallback_group_id_on_invalid_request: 7 }), 500) // has its own
    await fails(updateRoutingGroup(2, { fallback_group_id_on_invalid_request: 4 }), 500) // openai group
    await fails(updateRoutingGroup(5, { fallback_group_id_on_invalid_request: 4 }), 500) // subscription group
  })

  it('a set invalid-request fallback is checked again on every update: it blocks an unrelated change once it went stale', async () => {
    await updateRoutingGroup(7, { model_routing_enabled: true })
    // 4 now has an invalid-request fallback of its own: group 7's stored one no longer qualifies.
    await updateRoutingGroup(4, { fallback_group_id_on_invalid_request: 1 })
    await fails(updateRoutingGroup(7, { model_routing_enabled: false }), 500)
    expect(mockRoutingGroup(7)!.model_routing_enabled).toBe(true)
    await updateRoutingGroup(7, { fallback_group_id_on_invalid_request: 0 })
    await updateRoutingGroup(7, { model_routing_enabled: false })
    expect(mockRoutingGroup(7)).toMatchObject({ model_routing_enabled: false, fallback_group_id_on_invalid_request: null })
  })

  it('a refused update saves nothing', async () => {
    await fails(updateRoutingGroup(1, { model_routing_enabled: true, fallback_group_id: 7 }), 500)
    expect(mockRoutingGroup(1)).toMatchObject({ model_routing_enabled: false, fallback_group_id: null })
  })

  it('what the real server does with a platform in the body: it is applied (so the page must never send one)', async () => {
    await http.put('/admin/groups/1', { platform: 'openai' })
    expect(mockRoutingGroup(1)!.platform).toBe('openai')
  })
})

/** The shared accounts mock (accountsData.ts): what this page needs from it. `updated_at` moves with every write. */
const record = (id: number) => {
  const { updated_at: _u, ...rest } = mockAccountRecord(id)!
  void _u
  return rest
}

describe('the shared accounts mock serves what the routing page needs', () => {
  it('lists the accounts of a group by name, reads mixed scheduling from extra', async () => {
    expect((await listGroupAccounts(2)).items.map((a) => a.name)).toEqual(['openai-limited', 'openai-main'])
    expect(await listGroupAccounts(99)).toEqual({ items: [], total: 0 })
    expect((await listGroupAccounts(1)).items.filter((a) => a.mixed_scheduling)).toEqual([])
    patchMockAccount(8, { extra: { mixed_scheduling: true } })
    expect((await listGroupAccounts(1)).items.filter((a) => a.mixed_scheduling).map((a) => a.name)).toEqual(['antigravity-main'])
  })

  it('one field per request: the others, credentials and extra are untouched', async () => {
    const before = record(1)
    const saved = await updateAccountScheduling(1, { priority: 7 })
    expect(saved.priority).toBe(7)
    expect(record(1)).toEqual({ ...before, priority: 7 })
    await updateAccountScheduling(1, { concurrency: 3 })
    await updateAccountScheduling(1, { load_factor: 12 })
    expect(record(1)).toEqual({ ...before, priority: 7, concurrency: 3, load_factor: 12 })
  })

  it('load_factor: <= 0 clears it, above 10000 is refused as a plain error', async () => {
    await updateAccountScheduling(1, { load_factor: 0 })
    expect(record(1).load_factor).toBeNull()
    await fails(updateAccountScheduling(1, { load_factor: 10001 }), 500)
    await updateAccountScheduling(1, { load_factor: 10000 })
    expect(record(1).load_factor).toBe(10000)
  })

  it('what a sloppy request would destroy: a partial credentials object drops the other keys, group_ids [] unbinds', async () => {
    await http.put('/admin/accounts/1', { credentials: { base_url: 'https://x.example' } })
    expect(record(1).credentials).toEqual({ api_key: 'sk-mock-openai-secret-0000000000', base_url: 'https://x.example' })
    await http.put('/admin/accounts/1', { group_ids: [] })
    expect(record(1).group_ids).toEqual([])
  })

  it('answers never echo a secret', async () => {
    const [a] = (await http.get<{ items: Array<Record<string, unknown>> }>('/admin/accounts', { params: { search: 'openai-main' } })).data.items
    expect(JSON.stringify(a)).not.toContain('sk-mock')
    expect(a.credentials_status).toEqual({ has_api_key: true })
  })

  it('the settings carry the scheduler keys: the effective value wins over the configured one', async () => {
    const p = await getSchedulerParams()
    expect(p.flags).toEqual({ enabled: true, sticky_weighted_enabled: true, subscription_priority_enabled: false })
    expect(p.numbers.lb_top_k).toBe('5')
    expect(p.numbers.weight_queue).toBe('0.7')
  })
})

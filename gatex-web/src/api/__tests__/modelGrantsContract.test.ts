/**
 * The 模型授权 mock against the handler (handlers_grants.go, grants/manage.go): the wire keys, who may grant what
 * (platform: every granted model; team admin: only what it holds), the scope by team path, self-target, open models,
 * and all-or-nothing writes.
 */
import { describe, expect, it } from 'vitest'
import { grantModelMembers, listGrantableModels, listGrantHolders, revokeModelMember } from '../modelGrants'
import { patchMockCatalogModel } from '../mock/catalogData'
import { mockModelGrants } from '../mock/modelGrantsData'
import { errorMessage } from '../errors'
import { loginAs } from '@/views/keys/__tests__/helpers'

const MODEL_KEYS = ['code', 'display_name', 'holders', 'id', 'platform', 'status']
const HOLDER_KEYS = ['created_at', 'display_name', 'effective', 'email', 'granted_by_name', 'member_id', 'member_status', 'team_id', 'team_name']
const keys = (o: object) => Object.keys(o).sort()
const held = (modelId: number) => mockModelGrants().filter((g) => g.model_id === modelId).map((g) => g.member_id).sort((a, b) => a - b)

describe('model grants mock: the platform administrator', () => {
  it('lists every model with access granted, with the wire keys; holders by team path then e-mail', async () => {
    await loginAs('admin@gatex.dev')
    const models = await listGrantableModels()
    expect(models.map((m) => m.code)).toEqual(['claude-opus-5-5'])
    expect(keys(models[0])).toEqual(MODEL_KEYS)
    expect(models[0]).toMatchObject({ id: 4, display_name: 'Claude Opus 5.5', platform: 'anthropic', status: 'delisted', holders: 3 })
    const holders = await listGrantHolders(4)
    for (const h of holders) expect(keys(h)).toEqual(HOLDER_KEYS)
    expect(holders.map((h) => [h.email, h.team_name, h.effective, h.granted_by_name])).toEqual([
      ['alice@gatex.dev', '研发中心', true, '平台管理员'],
      ['bob@gatex.dev', '平台组', true, 'Alice'],
      ['erin@gatex.dev', '市场部', false, '平台管理员']
    ])
  })

  it('an open model cannot be granted; once granted it is listed and grants add only new holders', async () => {
    await loginAs('admin@gatex.dev')
    await expect(grantModelMembers(1, [10])).rejects.toMatchObject({ status: 409, reason: 'GATEX_GRANT_MODEL_OPEN' })
    patchMockCatalogModel(1, { access: 'granted' })
    expect((await listGrantableModels()).map((m) => m.code)).toEqual(['claude-opus-5-5', 'gpt-5'])
    expect(await grantModelMembers(1, [10, 11])).toEqual({ added: 2 })
    expect(await grantModelMembers(1, [10, 4])).toEqual({ added: 1 })
    expect(held(1)).toEqual([4, 10, 11])
    expect(await revokeModelMember(1, 10)).toEqual({ removed: true })
    expect(await revokeModelMember(1, 10)).toEqual({ removed: false })
  })

  it('member ids are 1..100 distinct; an unknown model or member is 404', async () => {
    await loginAs('admin@gatex.dev')
    await expect(grantModelMembers(4, [])).rejects.toMatchObject({ status: 400, reason: 'GATEX_INVALID_REQUEST' })
    await expect(grantModelMembers(4, [10, 10])).rejects.toMatchObject({ status: 400, reason: 'GATEX_INVALID_REQUEST' })
    await expect(grantModelMembers(4, Array.from({ length: 101 }, (_, i) => i + 1))).rejects.toMatchObject({ status: 400 })
    await expect(listGrantHolders(999)).rejects.toMatchObject({ status: 404, reason: 'GATEX_GRANT_MODEL_NOT_FOUND' })
    await expect(grantModelMembers(4, [999])).rejects.toMatchObject({ status: 404, reason: 'GATEX_GRANT_MEMBER_NOT_FOUND' })
    // A removed member cannot be granted.
    await expect(grantModelMembers(4, [13])).rejects.toMatchObject({ status: 404, reason: 'GATEX_GRANT_MEMBER_NOT_FOUND' })
  })
})

describe('model grants mock: a team administrator (转授)', () => {
  it('sees only the models it holds, holders within its scope', async () => {
    await loginAs('alice@gatex.dev', 0) // member 2, 研发中心 (/1/2/)
    const models = await listGrantableModels()
    expect(models.map((m) => [m.code, m.holders])).toEqual([['claude-opus-5-5', 2]])
    expect((await listGrantHolders(4)).map((h) => h.email)).toEqual(['alice@gatex.dev', 'bob@gatex.dev'])
  })

  it('a granter outside its scope is not named; a refused member is named in the error metadata', async () => {
    await loginAs('alice@gatex.dev', 0)
    const holders = await listGrantHolders(4)
    expect(holders.map((h) => [h.email, h.granted_by_name])).toEqual([
      ['alice@gatex.dev', '上级管理员'],
      ['bob@gatex.dev', 'Alice']
    ])
    await expect(grantModelMembers(4, [12, 10])).rejects.toMatchObject({ status: 404, metadata: { member_id: '12' } })
  })

  it('cannot target itself or a member outside its scope; one bad member writes nothing', async () => {
    await loginAs('alice@gatex.dev', 0)
    await expect(grantModelMembers(4, [2])).rejects.toMatchObject({ status: 403, reason: 'GATEX_SELF_TARGET' })
    await expect(revokeModelMember(4, 2)).rejects.toMatchObject({ status: 403, reason: 'GATEX_SELF_TARGET' })
    await expect(grantModelMembers(4, [10, 12])).rejects.toMatchObject({ status: 404, reason: 'GATEX_GRANT_MEMBER_NOT_FOUND' })
    await expect(revokeModelMember(4, 12)).rejects.toMatchObject({ status: 404, reason: 'GATEX_GRANT_MEMBER_NOT_FOUND' })
    expect(held(4)).toEqual([2, 4, 12])
    expect(await grantModelMembers(4, [10])).toEqual({ added: 1 })
    expect(mockModelGrants().find((g) => g.model_id === 4 && g.member_id === 10)!.granted_by_member_id).toBe(2)
    expect(await revokeModelMember(4, 4)).toEqual({ removed: true })
  })

  it('a model it does not hold is 404 whether or not it exists, open or granted', async () => {
    await loginAs('alice@gatex.dev', 0)
    await expect(listGrantHolders(1)).rejects.toMatchObject({ status: 404, reason: 'GATEX_GRANT_MODEL_NOT_FOUND' })
    await expect(listGrantHolders(999)).rejects.toMatchObject({ status: 404, reason: 'GATEX_GRANT_MODEL_NOT_FOUND' })
    patchMockCatalogModel(1, { access: 'granted' })
    await expect(grantModelMembers(1, [10])).rejects.toMatchObject({ status: 404, reason: 'GATEX_GRANT_MODEL_NOT_FOUND' })
    expect((await listGrantableModels()).map((m) => m.code)).toEqual(['claude-opus-5-5'])
  })

  it('the same person at a team where it holds nothing sees no model', async () => {
    await loginAs('alice@gatex.dev', 1) // member 3, 平台组
    expect(await listGrantableModels()).toEqual([])
    await expect(listGrantHolders(4)).rejects.toMatchObject({ status: 404, reason: 'GATEX_GRANT_MODEL_NOT_FOUND' })
  })

  it('a plain member is refused', async () => {
    await loginAs('bob@gatex.dev')
    await expect(listGrantableModels()).rejects.toMatchObject({ status: 403, reason: 'GATEX_NOT_TEAM_ADMIN' })
  })
})

describe('model grants: the refusals read in Chinese', () => {
  it.each([
    ['GATEX_GRANT_MODEL_NOT_FOUND', '模型不存在，或不在你可授权的范围内'],
    ['GATEX_GRANT_MODEL_OPEN', '这个模型对所有人开放，请先把可用范围设为仅授权成员'],
    ['GATEX_GRANT_MEMBER_NOT_FOUND', '成员不存在，或不在你的管理范围内'],
    ['GATEX_SELF_TARGET', '不能对自己执行该操作']
  ])('%s', (reason, text) => {
    expect(errorMessage({ reason, message: 'english' })).toBe(text)
  })
})

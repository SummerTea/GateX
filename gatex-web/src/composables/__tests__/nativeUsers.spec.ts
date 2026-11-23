import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RESOLVE_MAX_IDS } from '@/api/admin'
import { setMockFault } from '@/api/mock'
import { createNativeResolver, RESOLVE_TTL_MS, resolvedName } from '../nativeUsers'
import { captureRequests, loginAs } from '../../views/team/__tests__/helpers'

let cap: ReturnType<typeof captureRequests>
const calls = () => cap.where('GET', '/gatex/admin/native-users/resolve')
const idsOf = (i: number) => String(calls()[i].params.ids).split(',').map(Number)

beforeEach(async () => {
  await loginAs('admin@gatex.dev')
  cap = captureRequests()
})
afterEach(() => cap.stop())

describe('createNativeResolver', () => {
  it('asks once for the de-duplicated, valid ids and maps each to its person and team; unknown ids are null', async () => {
    const r = createNativeResolver()
    const out = await r.resolve([1004, 1002, 1004, null, undefined, 0, -3, 1.5, 9001, 1002])
    expect(calls()).toHaveLength(1)
    expect(idsOf(0)).toEqual([1004, 1002, 9001])
    expect([...out.keys()]).toEqual([1004, 1002, 9001])
    expect(out.get(1004)).toMatchObject({ member_id: 4, person: { email: 'bob@gatex.dev', display_name: 'Bob' }, team: { code: 'platform' } })
    expect(resolvedName(out.get(1002)!)).toBe('Alice')
    expect(out.get(9001)).toBeNull()
    expect(r.get(1004)?.person.email).toBe('bob@gatex.dev')
    expect(r.get(9001)).toBeNull()
  })

  it('ids already asked about (known or unknown) are not asked again; nothing new means no request', async () => {
    const r = createNativeResolver()
    await r.resolve([1004, 9001])
    await r.resolve([1004, 9001, 1002])
    expect(calls()).toHaveLength(2)
    expect(idsOf(1)).toEqual([1002])
    const again = await r.resolve([9001, 1004])
    expect(calls()).toHaveLength(2)
    expect(again.get(1004)?.member_id).toBe(4)
    await r.resolve([])
    expect(calls()).toHaveLength(2)
  })

  it('an answer is trusted for five minutes, then asked again (a renamed or moved person shows up without a reload)', async () => {
    const start = Date.now()
    const now = vi.spyOn(Date, 'now').mockImplementation(() => start)
    try {
      const r = createNativeResolver()
      await r.resolve([1004, 9001])
      now.mockImplementation(() => start + RESOLVE_TTL_MS - 1000)
      await r.resolve([1004, 9001])
      expect(calls()).toHaveLength(1)
      now.mockImplementation(() => start + RESOLVE_TTL_MS + 1000)
      await r.resolve([1004, 9001, 1002])
      expect(calls()).toHaveLength(2)
      expect(idsOf(1)).toEqual([1004, 9001, 1002])
      // fresh again
      await r.resolve([1004])
      expect(calls()).toHaveLength(2)
    } finally {
      now.mockRestore()
    }
  })

  it('more ids than the server takes in one request go out in batches of that size', async () => {
    const r = createNativeResolver()
    const ids = Array.from({ length: RESOLVE_MAX_IDS + 30 }, (_x, i) => 50000 + i)
    const out = await r.resolve(ids)
    expect(calls()).toHaveLength(2)
    expect(idsOf(0)).toHaveLength(RESOLVE_MAX_IDS)
    expect(idsOf(1)).toHaveLength(30)
    expect(out.size).toBe(RESOLVE_MAX_IDS + 30)
  })

  it('each resolver has its own cache (one per page view); a failure is the caller\'s to handle and is not cached', async () => {
    await createNativeResolver().resolve([1004])
    await createNativeResolver().resolve([1004])
    expect(calls()).toHaveLength(2)
    const r = createNativeResolver()
    setMockFault({ method: 'GET', path: '/gatex/admin/native-users/resolve', status: 500, body: { code: 500, message: 'boom' }, times: 1 })
    await expect(r.resolve([1004])).rejects.toMatchObject({ status: 500 })
    expect((await r.resolve([1004])).get(1004)?.member_id).toBe(4)
  })
})

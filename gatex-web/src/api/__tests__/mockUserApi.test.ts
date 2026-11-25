import { beforeEach, describe, expect, it, vi } from 'vitest'
import { http } from '../http'
import { clearMockFaults, setMockFault, setMockLatency } from '../mock'
import { createKey, deleteKey, listKeys, updateKey } from '../keys'
import { getAvailableGroups } from '../groups'
import { getDashboardTrend } from '../usage'
import { loginAs } from '@/views/keys/__tests__/helpers'

const DAY = 86400000
const day = (ms: number) => new Date(ms).toISOString()

beforeEach(async () => {
  await loginAs('bob@gatex.dev')
})

const fails = async (p: Promise<unknown>, status: number, reason?: string) => {
  const e = (await p.then(() => null, (x: unknown) => x)) as { status: number; reason?: string; code: number } | null
  expect(e).not.toBeNull()
  expect(e!.status).toBe(status)
  expect(e!.code).toBe(status) // like the Go envelope: code is the HTTP status
  if (reason !== undefined) expect(e!.reason).toBe(reason)
}

describe('mock /keys matches the Go handlers', () => {
  it('page_size: default 20, max 1000, invalid -> 20; page invalid -> 1', async () => {
    expect((await listKeys({})).page_size).toBe(20)
    expect((await listKeys({ page_size: 1000 })).page_size).toBe(1000)
    expect((await listKeys({ page_size: 1001 })).page_size).toBe(20)
    expect((await listKeys({ page_size: 0 })).page_size).toBe(20)
    expect((await listKeys({ page_size: -5 as number })).page_size).toBe(20)
    expect((await listKeys({ page: 0 })).page).toBe(1)
    const r = await listKeys({ page_size: 10 })
    expect([r.total, r.pages, r.items.length]).toEqual([35, 4, 10])
    expect((await listKeys({ search: 'zzzz' })).pages).toBe(1)
  })

  it('sort: only the backend fields; unknown falls back to id; NULLs first for DESC like Postgres', async () => {
    const byName = await listKeys({ sort_by: 'name', sort_order: 'asc', page_size: 50 })
    expect(byName.items.map((k) => k.name)).toEqual(byName.items.map((k) => k.name).slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
    const bogus = await listKeys({ sort_by: 'key', sort_order: 'asc', page_size: 50 })
    expect(bogus.items.map((k) => k.id)).toEqual(bogus.items.map((k) => k.id).slice().sort((a, b) => a - b))
    const desc = await listKeys({ sort_by: 'last_used_at', sort_order: 'desc', page_size: 50 })
    expect(desc.items[0].last_used_at).toBeNull() // NULLs first for DESC
    const lastNonNull = desc.items.findIndex((k) => k.last_used_at !== null)
    expect(desc.items.slice(lastNonNull).every((k) => k.last_used_at !== null)).toBe(true)
    const asc = await listKeys({ sort_by: 'last_used_at', sort_order: 'asc', page_size: 50 })
    expect(asc.items[0].last_used_at).not.toBeNull()
    expect(asc.items.at(-1)!.last_used_at).toBeNull()
  })

  it('group_id=0 returns keys without a group; a bad group_id is ignored; status is passed through', async () => {
    expect((await listKeys({ group_id: 0 })).total).toBe(0)
    expect((await listKeys({ group_id: 'abc' })).total).toBe(35)
    expect((await listKeys({ status: 'bogus' })).total).toBe(0)
  })

  it('names are HTML-escaped like the backend, on create and on update (and ip/limit fields may be null/omitted)', async () => {
    const k = await createKey({ name: `A & B <x> "q" 'r'`, group_id: 1 })
    expect(k.name).toBe('A &amp; B &lt;x&gt; &#34;q&#34; &#39;r&#39;')
    expect(k.ip_whitelist).toBeNull()
    expect(k).not.toHaveProperty('reset_5h_at')
    const u = await updateKey(k.id, { name: '<b>' })
    expect(u.name).toBe('&lt;b&gt;')
    expect(typeof (await getAvailableGroups())[0].description).toBe('string')
  })

  it('create validation: required name, bad IP, negative / NaN limits, expires_in_days <= 0, forbidden group', async () => {
    await fails(createKey({ name: '' }), 400)
    await fails(createKey({ name: 'x', ip_whitelist: ['not-an-ip'] }), 400, 'INVALID_IP_PATTERN')
    await fails(createKey({ name: 'x', ip_blacklist: ['10.0.0.0/33'] }), 400, 'INVALID_IP_PATTERN')
    await fails(createKey({ name: 'x', quota: -1 }), 400)
    await fails(http.post('/keys', { name: 'x', rate_limit_5h: 'NaN' }), 400)
    await fails(createKey({ name: 'x', expires_in_days: 0 }), 400)
    await fails(createKey({ name: 'x', group_id: 3 }), 403, 'GROUP_NOT_ALLOWED')
    const ok = await createKey({ name: 'x', ip_whitelist: ['10.0.0.0/8', '::1', '1.2.3.4'], group_id: 1 })
    expect(ok.ip_whitelist).toHaveLength(3)
  })

  it('create: expires_in_days is now + N days at the current time of day', async () => {
    const k = await createKey({ name: 'x', group_id: 1, expires_in_days: 2 })
    const diff = new Date(k.expires_at!).getTime() - Date.now()
    expect(diff).toBeGreaterThan(2 * DAY - 2 * 3600_000)
    expect(diff).toBeLessThan(2 * DAY + 2 * 3600_000)
    const d = new Date(k.expires_at!)
    expect(Math.abs(d.getHours() - new Date().getHours())).toBeLessThanOrEqual(1)
  })

  it('update accepts only the DTO fields, a bad status / expires_at format is 400, group is checked only when sent', async () => {
    const list = await listKeys({ page_size: 50 })
    const k = list.items.find((x) => x.status === 'active')!
    const u = await http.put(`/keys/${k.id}`, { key: 'sk-hijack', created_at: 'x', user_id: 9, name: 'n' }).then((r) => r.data)
    expect(u.key).toBe(k.key)
    expect(u.user_id).toBe(k.user_id)
    await fails(http.put(`/keys/${k.id}`, { status: 'expired' }), 400)
    await fails(http.put(`/keys/${k.id}`, { expires_at: '2026-01-01' }), 400)
    await fails(updateKey(k.id, { group_id: 3 }), 403, 'GROUP_NOT_ALLOWED')
    expect((await updateKey(k.id, { name: 'renamed' })).group_id).toBe(k.group_id)
  })

  it('reactivation rules (api_key_service.go Update): quota raise, extend expiry, clear expiry, status=active, reset_quota', async () => {
    const all = (await listKeys({ page_size: 50 })).items
    const exhausted = all.find((k) => k.status === 'quota_exhausted')!
    expect((await updateKey(exhausted.id, { name: 'still' })).status).toBe('quota_exhausted')
    expect((await updateKey(exhausted.id, { quota: exhausted.quota_used - 1 })).status).toBe('quota_exhausted')
    expect((await updateKey(exhausted.id, { quota: exhausted.quota_used + 50 })).status).toBe('active')
    const ex2 = all.filter((k) => k.status === 'quota_exhausted')[1]
    expect((await updateKey(ex2.id, { quota: 0 })).status).toBe('active') // unlimited
    const ex3 = all.filter((k) => k.status === 'quota_exhausted')[2]
    expect((await updateKey(ex3.id, { reset_quota: true })).status).toBe('active')
    const expired = all.filter((k) => k.status === 'expired')
    expect((await updateKey(expired[0].id, { expires_at: day(Date.now() - DAY) })).status).toBe('expired')
    expect((await updateKey(expired[0].id, { expires_at: day(Date.now() + DAY) })).status).toBe('active')
    expect((await updateKey(expired[1].id, { expires_at: '' })).status).toBe('active')
    expect((await updateKey(expired[2].id, { status: 'active' })).status).toBe('active')
  })

  it('name length is checked on the escaped value (<= 100), on create and update', async () => {
    const amp30 = '&'.repeat(30) + 'x'.repeat(70) // 30 * 5 + 70 = 220 escaped
    await fails(createKey({ name: amp30, group_id: 1 }), 400)
    const ok = await createKey({ name: '&'.repeat(20), group_id: 1 }) // exactly 100 escaped
    expect(ok.name.length).toBe(100)
    await fails(updateKey(ok.id, { name: '&'.repeat(21) }), 400)
    expect((await updateKey(ok.id, { name: 'x'.repeat(100) })).name.length).toBe(100)
  })

  it('search matches the name OR the key value (case-insensitive)', async () => {
    const k = (await listKeys({})).items[3]
    const frag = k.key.slice(10, 22).toUpperCase()
    const r = await listKeys({ search: frag })
    expect(r.items.map((x) => x.id)).toContain(k.id)
    expect(r.total).toBeLessThan(35)
    expect((await listKeys({ search: '生产' })).total).toBe(4)
  })

  it('delete removes the key; unknown id is 404 API_KEY_NOT_FOUND', async () => {
    const k = (await listKeys({})).items[0]
    await deleteKey(k.id)
    await fails(deleteKey(k.id), 404, 'API_KEY_NOT_FOUND')
    expect((await listKeys({})).total).toBe(34)
  })
})

describe('mock trend is sparse like the backend', () => {
  it('returns only days with data', async () => {
    const r = await getDashboardTrend({ start_date: '2026-11-15', end_date: '2026-11-21' })
    expect(r.trend.length).toBeLessThan(7)
    expect(r.trend.length).toBeGreaterThan(0)
  })
})

describe('mock controls', () => {
  it('setMockFault: status/body, method filter, times, and fall-through after exhaustion', async () => {
    setMockFault({ method: 'GET', path: '/keys', status: 503, body: { code: 503, message: 'down', reason: 'X' }, times: 2 })
    await fails(listKeys({}), 503, 'X')
    await fails(listKeys({}), 503, 'X')
    expect((await listKeys({})).total).toBe(35)
    setMockFault({ method: 'POST', path: '/keys', status: 500 })
    expect((await listKeys({})).total).toBe(35) // other methods unaffected
    await fails(createKey({ name: 'x' }), 500)
    clearMockFaults()
    expect((await createKey({ name: 'x', group_id: 1 })).id).toBeGreaterThan(0)
  })

  it('setMockFault delayMs and setMockLatency slow responses down', async () => {
    setMockLatency(30)
    let t = Date.now()
    await listKeys({})
    expect(Date.now() - t).toBeGreaterThanOrEqual(25)
    setMockLatency(0)
    setMockFault({ path: '/groups/available', delayMs: 40, times: 1 })
    t = Date.now()
    await getAvailableGroups()
    expect(Date.now() - t).toBeGreaterThanOrEqual(35)
  })

  it('an aborted request really cancels (CanceledError), before and during the wait', async () => {
    setMockLatency(200)
    const c = new AbortController()
    const p = listKeys({}, c.signal)
    setTimeout(() => c.abort(), 10)
    const started = Date.now()
    const e = (await p.then(() => null, (x: unknown) => x)) as { code?: string }
    expect(e.code).toBe('ERR_CANCELED')
    expect(Date.now() - started).toBeLessThan(150)
    const pre = new AbortController()
    pre.abort()
    const e2 = (await listKeys({}, pre.signal).then(() => null, (x: unknown) => x)) as { code?: string }
    expect(e2.code).toBe('ERR_CANCELED')
  })
})

describe('mock /usage/dashboard/snapshot-v2 matches the Go handler', () => {
  const snap = (params: Record<string, unknown>) => http.get<{ trend?: unknown; models?: unknown; groups?: unknown }>('/usage/dashboard/snapshot-v2', { params: { start_date: day(Date.now() - 3 * DAY).slice(0, 10), end_date: day(Date.now()).slice(0, 10), ...params } }).then((r) => r.data)

  it('booleans are read as strconv.ParseBool does: 1 t T TRUE true True / 0 f F FALSE false False; anything else is a 400', async () => {
    for (const v of ['1', 't', 'T', 'TRUE', 'true', 'True', true]) expect((await snap({ include_trend: v })).trend, String(v)).toBeDefined()
    for (const v of ['0', 'f', 'F', 'FALSE', 'false', 'False', false]) expect((await snap({ include_trend: v })).trend, String(v)).toBeUndefined()
    await fails(snap({ include_trend: 'yes' }), 400)
    await fails(snap({ include_model_stats: 'tRUE' }), 400)
  })

  it('days are the days of the request\'s own zone', async () => {
    // The generated records sit every 3 hours back from now, so whether the two day lists differ depended on the
    // hour the test ran (the edge days of the range may or may not hold a record in each zone). The clock is pinned
    // (Date only; timers stay real for the mock's own latency) to 00:30 UTC: the range is 11-22..11-25 and the newest
    // record (00:30Z on the 25th) is 14:30 on the 25th at UTC+14 but 13:30 on the 24th at UTC-11.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-25T00:30:00Z'))
    try {
      const all = (await snap({ include_trend: true, timezone: 'Pacific/Kiritimati' })).trend as Array<{ date: string }>
      const east = (await snap({ include_trend: true, timezone: 'Pacific/Pago_Pago' })).trend as Array<{ date: string }>
      // the same instants fall on different days a day apart (UTC+14 and UTC-11)
      expect(JSON.stringify(all.map((p) => p.date))).not.toBe(JSON.stringify(east.map((p) => p.date)))
      expect(all.map((p) => p.date)).toEqual(['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25'])
      expect(east.map((p) => p.date)).toEqual(['2026-11-22', '2026-11-23', '2026-11-24'])
    } finally {
      vi.useRealTimers()
    }
  })
})

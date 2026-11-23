import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import type { UsageRecord } from '@/api/usageRecords'
import { usageCsv } from '../usageExport'
import { $, $$, click, spyConsole, waitFor } from '../../team/__tests__/helpers'
import { cellsOf, openUsage, tableRows } from './usageHelpers'

vi.setConfig({ testTimeout: 15000 })

let page: Awaited<ReturnType<typeof openUsage>>
let con: ReturnType<typeof spyConsole>
const lists = () => page.get(/^\/admin\/usage$/)
const resolves = () => page.get(/^\/gatex\/admin\/native-users\/resolve$/)
const idsOf = (i: number) => String(resolves()[i].params.ids).split(',').map(Number)

async function open(url = '/usage/all', setup?: () => void) {
  page = await openUsage('admin@gatex.dev', url, 0, setup)
  await waitFor(() => tableRows().length > 0 && !$('[data-test=usage-table] .animate-pulse'))
  await flushPromises()
}

beforeEach(() => {
  con = spyConsole()
})
afterEach(() => {
  page?.cap.stop()
  con.restore()
  cleanup()
})

describe('调用明细 · 全平台: real people instead of upstream addresses', () => {
  it('one resolve request per page, for the de-duplicated user ids of that page (never one per row)', async () => {
    await open()
    expect(lists()).toHaveLength(1)
    expect(resolves()).toHaveLength(1)
    const ids = idsOf(0)
    expect(tableRows()).toHaveLength(20)
    expect(ids.length).toBeLessThan(20) // several rows per user
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every((id) => Number.isInteger(id) && id > 1000)).toBe(true)
    // every row is a person with the team code; no row shows the synthetic address
    expect($$('[data-test=usage-who]')).toHaveLength(20)
    expect(tableRows().some((r) => /^Bobplatform/.test(cellsOf(r)[1]))).toBe(true)
  })

  it('the next page asks only about users it has not asked about yet', async () => {
    await open()
    const first = new Set(idsOf(0))
    await page.router.push('/usage/all?page=2')
    await waitFor(() => lists().length === 2)
    await waitFor(() => tableRows().length > 0 && $$('[data-test=usage-who]').length === tableRows().length)
    expect(resolves().length).toBeLessThanOrEqual(2)
    if (resolves().length === 2) expect(idsOf(1).filter((id) => first.has(id))).toEqual([])
  })

  it('a user GateX does not know keeps the upstream address, marked 上游用户', async () => {
    await open('/usage/all', () => setMockFault({ method: 'GET', path: '/gatex/admin/native-users/resolve', body: { code: 0, message: 'success', data: { resolved: [], unknown: [1004] } } }))
    expect(resolves()).toHaveLength(1)
    expect($$('[data-test=usage-who]')).toHaveLength(0)
    const cells = $$('[data-test=usage-upstream-user]')
    expect(cells).toHaveLength(20)
    expect(cells.every((c) => /^(root|rd|platform|mkt)-.+@gatex\.dev上游用户$/.test(c.textContent!.replace(/\s+/g, '')))).toBe(true)
  })

  it('a resolve that fails does not break the list: the rows are shown with the upstream addresses', async () => {
    await open('/usage/all', () => setMockFault({ method: 'GET', path: '/gatex/admin/native-users/resolve', status: 500, body: { code: 500, message: 'boom' } }))
    expect(tableRows()).toHaveLength(20)
    expect($$('[data-test=usage-upstream-user]')).toHaveLength(20)
    expect($('[data-test=usage-table] [data-test=list-error]')).toBeNull()
    // and the page says that the names could not be read
    expect($('[data-test=usage-who-failed]')!.textContent).toBe('无法读取用户信息，下列为上游用户地址。')
  })

  it('no such notice when the resolve answered, also when it answered "unknown" for everybody', async () => {
    await open()
    expect($('[data-test=usage-who-failed]')).toBeNull()
    cleanup()
    page.cap.stop()
    await open('/usage/all', () => setMockFault({ method: 'GET', path: '/gatex/admin/native-users/resolve', body: { code: 0, message: 'success', data: { resolved: [], unknown: [] } } }))
    expect($$('[data-test=usage-upstream-user]')).toHaveLength(20)
    expect($('[data-test=usage-who-failed]')).toBeNull()
  })

  it('the detail drawer names the person, the team and the upstream user', async () => {
    await open('/usage/all?user=1004')
    click(tableRows()[0].querySelector('[data-test=usage-detail]'))
    await waitFor(() => !!$('[data-test=usage-detail-body]'))
    const text = $('[data-test=usage-detail-body]')!.textContent!.replace(/\s+/g, ' ')
    expect(text).toContain('Bob（bob@gatex.dev）')
    expect(text).toContain('平台组（platform）')
    expect(text).toContain('上游用户')
    expect(text).toContain('platform-bob@gatex.dev')
    // still one resolve: opening a row asks nothing
    expect(resolves()).toHaveLength(1)
  })
})

describe('usageCsv: the platform list', () => {
  const row = (over: Partial<UsageRecord>): UsageRecord =>
    ({ id: 1, request_id: 'r1', api_key_id: 1, group_id: null, model: 'm', input_tokens: 1, output_tokens: 2, cache_creation_tokens: 0, cache_read_tokens: 0, input_cost: 0, output_cost: 0, cache_creation_cost: 0, cache_read_cost: 0, total_cost: 0.1, actual_cost: 0.1, rate_multiplier: 1, billing_type: 0, request_type: 'sync', stream: false, duration_ms: 10, first_token_ms: null, image_count: 0, created_at: '2026-11-22T00:00:00Z', ...over }) as UsageRecord

  it('writes the person, their e-mail and team, and the upstream address; an unknown user has only the last', () => {
    const csv = usageCsv(
      [
        row({ user: { id: 1004, email: 'platform-bob@gatex.dev' }, who: { name: 'Bob', email: 'bob@gatex.dev', team_code: 'platform', team_name: '平台组', member_status: 'active' } }),
        row({ id: 2, user: { id: 9001, email: 'legacy@upstream.invalid' } })
      ],
      ['user', 'account']
    )
    // The file starts with a byte-order mark (written as a code point: no invisible character in this source).
    expect(csv.codePointAt(0)).toBe(0xfeff)
    const [head, a, b] = csv.slice(1).split('\r\n')
    expect(head.split(',').slice(0, 6)).toEqual(['时间', '用户', '用户邮箱', '用户团队', '上游用户', '上游账号'])
    expect(a.split(',').slice(1, 5)).toEqual(['Bob', 'bob@gatex.dev', '平台组（platform）', 'platform-bob@gatex.dev'])
    expect(b.split(',').slice(1, 5)).toEqual(['', '', '', 'legacy@upstream.invalid'])
  })

  it('a row whose resolve failed says 未解析 in the 用户 column, so it is not read as "nobody in GateX"', () => {
    const csv = usageCsv([row({ user: { id: 1004, email: 'platform-bob@gatex.dev' }, whoFailed: true })], ['user', 'account'])
    expect(csv.slice(1).split('\r\n')[1].split(',').slice(1, 5)).toEqual(['未解析', '', '', 'platform-bob@gatex.dev'])
  })
})

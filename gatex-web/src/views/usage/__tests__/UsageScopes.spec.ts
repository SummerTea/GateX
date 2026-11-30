import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import { formatDate } from '@/components/house'
import { effectiveRange } from '../usageFilters'
import { toTeamRecordParams } from '../usageSource'
import { $, $$, btn, click, pickOption, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'
import { cellsOf, headers, labelFor, openUsage, readBlob, tableRows } from './usageHelpers'

vi.setConfig({ testTimeout: 20000 })

let page: Awaited<ReturnType<typeof openUsage>>
let con: ReturnType<typeof spyConsole>

const RECORDS = /\/teams\/\d+\/usage-records$/
const TOTALS = /\/teams\/\d+\/usage$/
const recordCalls = () => page.get(RECORDS)
const totalCalls = () => page.get(TOTALS)
const adminCalls = () => page.get(/^\/admin\/usage$/)
const platformCalls = () => page.get(/^\/gatex\/admin\/usage-records$/)
const ownCalls = () => page.get(/^\/usage$/)
const range = () => effectiveRange({ from: '', to: '' })

async function open(email: string, url: string, index = 0, setup?: () => void | Promise<void>) {
  page = await openUsage(email, url, index, setup)
  await waitFor(() => tableRows().length > 0 || !!$('[data-test=list-error], [data-test=list-empty], [data-test=list-no-results]'))
  await flushPromises()
  return page
}

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  page?.cap.stop()
  con.restore()
  cleanup()
  vi.restoreAllMocks()
})

describe('调用明细: the scope switch per role', () => {
  const scopeLinks = () => $$('[data-test=usage-scope] a').map((a) => [a.textContent!.trim(), a.getAttribute('href'), a.getAttribute('aria-current')])

  it('a member has only their own list and no switch at all', async () => {
    await open('bob@gatex.dev', '/usage')
    expect($('[data-test=usage-scope]')).toBeNull()
    expect(document.body.textContent).not.toContain('全平台')
    expect(ownCalls()).toHaveLength(1)
    expect(recordCalls()).toHaveLength(0)
    expect(adminCalls()).toHaveLength(0)
  })

  it('a team admin: 我的 / 团队', async () => {
    const { router } = await open('alice@gatex.dev', '/usage')
    expect(scopeLinks()).toEqual([
      ['我的', '/usage', 'page'],
      ['团队', '/usage/team', null]
    ])
    expect(ownCalls()).toHaveLength(1)
    click($('[data-test=scope-team]'))
    await waitFor(() => recordCalls().length === 1)
    expect(router.currentRoute.value.path).toBe('/usage/team')
    expect(scopeLinks().map((s) => s[2])).toEqual([null, 'page'])
    expect(adminCalls()).toHaveLength(0)
    // and back: the own list is asked again, with its own filters
    await waitFor(() => tableRows().length > 0)
    click($('[data-test=scope-mine]'))
    await waitFor(() => ownCalls().length === 2)
    expect(router.currentRoute.value.fullPath).toBe('/usage')
    expect($$('[data-test=page-tabs] [role=tab]').map((b) => b.textContent!.trim())).toEqual(['调用明细', '错误请求'])
  })

  it('the platform admin: 我的 / 团队 / 全平台', async () => {
    const { router } = await open('admin@gatex.dev', '/usage')
    expect(scopeLinks().map((s) => s.slice(0, 2))).toEqual([
      ['我的', '/usage'],
      ['团队', '/usage/team'],
      ['全平台', '/usage/all']
    ])
    click($('[data-test=scope-all]'))
    await waitFor(() => platformCalls().length === 1)
    expect(router.currentRoute.value.path).toBe('/usage/all')
    expect(recordCalls()).toHaveLength(0)
    expect(adminCalls()).toHaveLength(0)
    // 全平台 has its own 错误请求 (the ops error log)
    expect($$('[data-test=page-tabs] [role=tab]').map((b) => b.textContent!.trim())).toEqual(['调用明细', '错误请求'])
  })

  it('a filter of one scope does not travel to another', async () => {
    const { router } = await open('alice@gatex.dev', '/usage/team?model=gpt-4o&subtree=1')
    expect(recordCalls()[0].params).toMatchObject({ model: 'gpt-4o', subtree: 1 })
    click($('[data-test=scope-mine]'))
    await waitFor(() => ownCalls().length === 1)
    expect(router.currentRoute.value.query).toEqual({})
    expect(ownCalls()[0].params).not.toHaveProperty('model')
  })
})

describe('调用明细 · 团队 (GET /gatex/team/teams/:id/usage-records)', () => {
  it('asks the own team for the last seven days, newest first; the table adds 成员 and 团队; the strip is the team totals', async () => {
    await open('alice@gatex.dev', '/usage/team')
    expect(recordCalls()).toHaveLength(1)
    expect(recordCalls()[0].url).toBe('/gatex/team/teams/2/usage-records')
    expect(recordCalls()[0].params).toMatchObject({ start: range().from, end: range().to, page_size: 20, sort_order: 'desc' })
    expect(typeof recordCalls()[0].params.timezone).toBe('string')
    for (const k of ['cursor', 'subtree', 'member_id', 'model', 'request_id', 'stream', 'billing_type', 'with_total']) expect(recordCalls()[0].params).not.toHaveProperty(k)
    expect(headers()).toEqual(['时间', '成员', '团队', '模型', '密钥', '类型', '计费', '输入 Token', '输出 Token', '缓存 Token', '费用', '耗时', '操作'])
    expect(tableRows()).toHaveLength(20)
    // name over e-mail in one cell
    const people = new Set(tableRows().map((r) => cellsOf(r)[1].replace(/\s+/g, '')))
    expect([...people].sort()).toEqual(['Alicealice@gatex.dev', 'Davedave@gatex.dev'])
    expect(new Set(tableRows().map((r) => cellsOf(r)[2]))).toEqual(new Set(['研发中心']))

    await waitFor(() => totalCalls().length === 1 && $('[data-test=usage-stats]')!.textContent!.includes('成员数'))
    expect(totalCalls()[0].url).toBe('/gatex/team/teams/2/usage')
    expect(totalCalls()[0].params).toMatchObject({ start: range().from, end: range().to })
    expect(totalCalls()[0].params).not.toHaveProperty('subtree')
    const strip = $('[data-test=usage-stats]')!.textContent!
    for (const s of ['请求数', 'Token 总数', '实际费用', '成员数']) expect(strip).toContain(s)
    expect(strip).not.toContain('平均耗时')
  })

  it('every filter of a deep link reaches the request', async () => {
    await open('alice@gatex.dev', '/usage/team?team=3&subtree=1&member=4&model=gpt-4o&request=req_4_0001&stream=0&billing=0&range_from=2026-01-01&range_to=2026-03-31')
    expect(recordCalls()[0].url).toBe('/gatex/team/teams/3/usage-records')
    expect(recordCalls()[0].params).toMatchObject({
      start: '2026-01-01',
      end: '2026-03-31',
      subtree: 1,
      member_id: 4,
      model: 'gpt-4o',
      request_id: 'req_4_0001',
      stream: 0,
      billing_type: 0
    })
  })

  it('含下级, the member select, the request id, the model and the two selects each reach the request', async () => {
    await open('alice@gatex.dev', '/usage/team')
    click($('[data-test=subtree]'))
    await waitFor(() => recordCalls().length === 2)
    expect(recordCalls()[1].params.subtree).toBe(1)

    // the member list is searched on the server for the picked team and scope
    const memberCalls = () => page.get(/\/teams\/2\/members$/)
    await waitFor(() => memberCalls().some((c) => c.params.subtree === 1))
    expect(memberCalls().at(-1)!.params).toMatchObject({ status: 'all', page_size: 20, subtree: 1 })
    await pickOption(labelFor('成员'), 'Bob（bob@gatex.dev）')
    await waitFor(() => recordCalls().length === 3)
    expect(recordCalls()[2].params).toMatchObject({ member_id: 4, subtree: 1 })
    await waitFor(() => tableRows().length > 0 && tableRows().every((r) => cellsOf(r)[1].includes('bob@gatex.dev')))
    expect(new Set(tableRows().map((r) => cellsOf(r)[2]))).toEqual(new Set(['平台组']))

    click($('[data-test=qf-more]'))
    await flushPromises()
    setInput($<HTMLInputElement>(`#${labelFor('请求 ID')}`), ' req_4_0002 ')
    setInput($<HTMLInputElement>(`#${labelFor('模型')}`), 'claude-sonnet-4')
    click($('[data-test=qf-search]'))
    await waitFor(() => recordCalls().length === 4)
    expect(recordCalls()[3].params).toMatchObject({ request_id: 'req_4_0002', model: 'claude-sonnet-4', member_id: 4 })
    await waitFor(() => tableRows().length === 1)

    setInput($<HTMLInputElement>(`#${labelFor('请求 ID')}`), '')
    setInput($<HTMLInputElement>(`#${labelFor('模型')}`), '')
    await pickOption(labelFor('请求类型'), '非流式')
    await waitFor(() => recordCalls().length === 5)
    expect(recordCalls()[4].params).toMatchObject({ stream: 0 })
    expect(recordCalls()[4].params).not.toHaveProperty('request_id')
    await pickOption(labelFor('计费方式'), '订阅')
    await waitFor(() => recordCalls().length === 6)
    expect(recordCalls()[5].params).toMatchObject({ stream: 0, billing_type: 1, member_id: 4, subtree: 1 })
  })

  it('the team picker changes the team, drops the member filter and keeps the rest; 重置 keeps the team', async () => {
    const { router } = await open('alice@gatex.dev', '/usage/team?member=11&subtree=1')
    expect(recordCalls()[0].params).toMatchObject({ member_id: 11, subtree: 1 })
    await pickOption(labelFor('团队'), '平台组（platform）')
    await waitFor(() => recordCalls().length === 2)
    expect(recordCalls()[1].url).toBe('/gatex/team/teams/3/usage-records')
    expect(recordCalls()[1].params).not.toHaveProperty('member_id')
    expect(recordCalls()[1].params.subtree).toBe(1)
    click($('[data-test=qf-reset]'))
    await waitFor(() => recordCalls().length === 3)
    expect(recordCalls()[2].url).toBe('/gatex/team/teams/3/usage-records')
    expect(recordCalls()[2].params).not.toHaveProperty('subtree')
    await waitFor(() => Object.keys(router.currentRoute.value.query).join() === 'team')
  })

  it('the totals endpoint has no member / model / request / type / billing filter: with one set the strip says "not applicable" and asks nothing', async () => {
    await open('alice@gatex.dev', '/usage/team')
    await waitFor(() => totalCalls().length === 1 && !!$('[data-test=usage-stats]')!.textContent!.includes('请求数'))
    await pickOption(labelFor('成员'), 'Dave（dave@gatex.dev）')
    await waitFor(() => recordCalls().length === 2)
    await waitFor(() => !!$('[data-test=usage-stats-na]'))
    expect($('[data-test=usage-stats-na]')!.textContent).toBe('当前筛选条件没有对应的汇总数据。')
    expect($('[data-test=usage-stats]')!.textContent).not.toContain('请求数')
    expect(totalCalls()).toHaveLength(1)
    cleanup()

    for (const q of ['model=gpt-4o', 'request=req_2_0001', 'stream=1', 'billing=0']) {
      await open('alice@gatex.dev', `/usage/team?${q}`)
      await waitFor(() => !!$('[data-test=usage-stats-na]'))
      expect(totalCalls()).toHaveLength(0)
      page.cap.stop()
      cleanup()
    }
    // team, 含下级 and the range are what the totals do know
    await open('alice@gatex.dev', '/usage/team?team=3&subtree=1&range_from=2026-11-01&range_to=2026-11-20')
    await waitFor(() => totalCalls().length === 1)
    expect(totalCalls()[0].url).toBe('/gatex/team/teams/3/usage')
    expect(totalCalls()[0].params).toMatchObject({ subtree: 1, start: '2026-11-01', end: '2026-11-20' })
    expect($('[data-test=usage-stats-na]')).toBeNull()
  })

  it('cursor paging: next sends the cursor of the page before, back the one already used; no page number in the URL', async () => {
    const { router } = await open('alice@gatex.dev', '/usage/team')
    expect($('[data-test=cursor-pager] span')!.textContent!.trim()).toBe('第 1 页')
    const first = tableRows().map((r) => cellsOf(r).join('|'))
    click($('[data-test=pager-next]'))
    click($('[data-test=pager-next]')) // a double click moves one page
    await waitFor(() => recordCalls().length === 2 && $('[data-test=cursor-pager] span')!.textContent!.trim() === '第 2 页')
    await waitFor(() => !($('[data-test=pager-next]') as HTMLButtonElement).disabled)
    expect(recordCalls()).toHaveLength(2)
    const c1 = String(recordCalls()[1].params.cursor)
    expect(atob(c1)).toMatch(/^d\d+\.\d+$/)
    expect(tableRows().map((r) => cellsOf(r).join('|'))).not.toEqual(first)

    click($('[data-test=pager-next]'))
    await waitFor(() => recordCalls().length === 3)
    await waitFor(() => !($('[data-test=pager-prev]') as HTMLButtonElement).disabled)
    const c2 = String(recordCalls()[2].params.cursor)
    expect(c2).not.toBe(c1)

    click($('[data-test=pager-prev]'))
    await waitFor(() => recordCalls().length === 4)
    expect(recordCalls()[3].params.cursor).toBe(c1)
    await waitFor(() => !($('[data-test=pager-prev]') as HTMLButtonElement).disabled)
    click($('[data-test=pager-prev]'))
    await waitFor(() => recordCalls().length === 5)
    expect(recordCalls()[4].params).not.toHaveProperty('cursor')
    await waitFor(() => tableRows().map((r) => cellsOf(r).join('|')).join() === first.join())
    expect(router.currentRoute.value.query).toEqual({})
    expect(totalCalls()).toHaveLength(1) // paging does not change the totals
  })

  it('a query that takes too long (503 GATEX_USAGE_QUERY_TIMEOUT) says to narrow the range or the filters, with retry', async () => {
    await open('alice@gatex.dev', '/usage/team?subtree=1', 0, () =>
      setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage-records', status: 503, body: { code: 503, message: 'the query took too long; narrow the time range or the filters', reason: 'GATEX_USAGE_QUERY_TIMEOUT' }, times: 1 })
    )
    await waitFor(() => !!$('[data-test=list-error]'))
    expect($('[data-test=list-error]')!.textContent).toContain('查询超时，请缩小时间范围或增加筛选条件')
    expect($('[data-test=cursor-pager]')).toBeNull()
    click(btn('重试', $('[data-test=usage-table]')!))
    await waitFor(() => recordCalls().length === 2 && tableRows().length === 20)
    expect(recordCalls()[1].params.subtree).toBe(1)
  })

  it('the same timeout on a later page keeps the way back', async () => {
    await open('alice@gatex.dev', '/usage/team')
    setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage-records', status: 503, body: { code: 503, message: 'x', reason: 'GATEX_USAGE_QUERY_TIMEOUT' }, times: 1 })
    click($('[data-test=pager-next]'))
    await waitFor(() => !!$('[data-test=list-error]'))
    expect(($('[data-test=pager-next]') as HTMLButtonElement).disabled).toBe(true)
    click($('[data-test=pager-prev]'))
    await waitFor(() => recordCalls().length === 3 && tableRows().length === 20)
    expect(recordCalls()[2].params).not.toHaveProperty('cursor')
  })

  it('a cursor the server no longer accepts (400 GATEX_INVALID_CURSOR): the list starts over from the first page, not a retry with the dead cursor', async () => {
    await open('alice@gatex.dev', '/usage/team')
    const first = tableRows().map((r) => cellsOf(r).join('|'))
    setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage-records', status: 400, body: { code: 400, message: 'invalid cursor', reason: 'GATEX_INVALID_CURSOR' }, times: 1 })
    click($('[data-test=pager-next]'))
    await waitFor(() => recordCalls().length === 3)
    expect(typeof recordCalls()[1].params.cursor).toBe('string') // the refused request
    expect(recordCalls()[2].params).not.toHaveProperty('cursor') // the restart
    await waitFor(() => $('[data-test=cursor-pager] span')!.textContent!.trim() === '第 1 页' && tableRows().length === 20)
    expect($('[data-test=list-error]')).toBeNull()
    expect(tableRows().map((r) => cellsOf(r).join('|'))).toEqual(first)
    expect(($('[data-test=pager-prev]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('an inverted range is refused before any request (the same check as the dashboard)', () => {
    const f = { team: null, subtree: false, member: null, model: '', request: '', stream: '', billing: '' } as const
    expect(() => toTeamRecordParams({ ...f, range: { from: '2026-11-20', to: '2026-11-01' } })).toThrow(expect.objectContaining({ message: '开始日期不能晚于结束日期' }))
    expect(() => toTeamRecordParams({ ...f, range: { from: '2026-01-01', to: '2026-11-01' } })).toThrow(expect.objectContaining({ message: '时间范围不能超过 93 天' }))
    expect(toTeamRecordParams({ ...f, range: { from: '2026-11-01', to: '2026-11-01' } })).toMatchObject({ start: '2026-11-01', end: '2026-11-01' })
  })

  it('a deep link with more than 93 days is refused before any request, with the reason', async () => {
    await open('alice@gatex.dev', '/usage/team?range_from=2026-01-01&range_to=2026-11-21')
    await waitFor(() => !!$('[data-test=list-error]'))
    expect($('[data-test=list-error]')!.textContent).toContain('时间范围不能超过 93 天')
    expect(recordCalls()).toHaveLength(0)
    expect(totalCalls()).toHaveLength(0)
  })

  it('a team outside the scope is the 404 text of the list', async () => {
    await open('alice@gatex.dev', '/usage/team?team=4', 1)
    await waitFor(() => !!$('[data-test=list-error]'))
    expect($('[data-test=list-error]')!.textContent).toContain('对象不存在，或不在你的管理范围内')
  })

  it('the detail of a team record is GET /gatex/team/usage-records/:id and names the member and the team, not the upstream side', async () => {
    await open('alice@gatex.dev', '/usage/team')
    click($('[data-test=usage-detail]'))
    await waitFor(() => page.get(/^\/gatex\/team\/usage-records\/\d+$/).length === 1)
    // the member and the team come with the answer: wait for them, not for the request
    await waitFor(() => /团队名称：研发中心（rd）/.test($('[data-test=usage-detail-body]')?.textContent ?? ''))
    const text = $('[data-test=usage-detail-body]')!.textContent!
    expect(text).toMatch(/成员：(Alice（alice@gatex\.dev）|Dave（dave@gatex\.dev）)/)
    expect(text).toContain('团队名称：研发中心（rd）')
    expect(text).not.toContain('上游')
    expect(page.get(/^\/usage\/\d+$/)).toHaveLength(0)
  })

  describe('export', () => {
    let blobs: Blob[]
    let names: string[]
    beforeEach(() => {
      blobs = []
      names = []
      URL.createObjectURL = vi.fn((b: Blob) => (blobs.push(b), 'blob:mock')) as never
      URL.revokeObjectURL = vi.fn()
      const realClick = HTMLElement.prototype.click
      vi.spyOn(HTMLElement.prototype, 'click').mockImplementation(function (this: HTMLElement) {
        if (this instanceof HTMLAnchorElement && this.download) names.push(this.download)
        else realClick.call(this)
      })
    })

    it('walks the cursor at 100 a page under the applied filters and writes the member and team columns', async () => {
      await open('alice@gatex.dev', '/usage/team?stream=0')
      const before = recordCalls().length
      click($('[data-test=export]'))
      await waitFor(() => blobs.length === 1)
      const calls = recordCalls().slice(before)
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.every((c) => c.params.page_size === 100 && c.params.stream === 0 && c.params.sort_order === 'desc')).toBe(true)
      expect(calls[0].params).not.toHaveProperty('cursor')
      calls.slice(1).forEach((c) => expect(typeof c.params.cursor).toBe('string'))
      const lines = (await readBlob(blobs[0])).trim().split('\r\n')
      expect(lines[0].startsWith('时间,成员,成员邮箱,团队,请求ID,模型,密钥')).toBe(true)
      expect(lines.length).toBeGreaterThan(20)
      expect(lines.slice(1).every((l) => /,(alice|dave)@gatex\.dev,研发中心（rd）,req_/.test(l) && l.includes(',同步,'))).toBe(true)
      expect(new Set(lines.slice(1).map((l) => l.split(',')[4])).size).toBe(lines.length - 1) // no row twice
      expect(names[0]).toBe(`调用明细-${range().from}至${range().to}.csv`)
    })

    it('a page that fails in the middle (not a 429): what was read is offered as an incomplete file, with the error', async () => {
      const from = formatDate(new Date(Date.now() - 20 * 86400000))
      const to = formatDate(new Date(Date.now() + 86400000))
      await open('alice@gatex.dev', `/usage/team?range_from=${from}&range_to=${to}`)
      const before = recordCalls().length
      setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage-records', times: 1 }) // the first export page passes
      setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage-records', status: 503, body: { code: 503, message: 'x', reason: 'GATEX_USAGE_QUERY_TIMEOUT' }, times: 1 })
      click($('[data-test=export]'))
      await waitFor(() => !!$('[data-test=export-partial]'))
      expect(recordCalls().slice(before)).toHaveLength(2) // no silent retry of the failed page
      expect(blobs).toHaveLength(0)
      expect($('[data-test=export-partial] span')!.textContent).toBe('导出中断：查询超时，请缩小时间范围或增加筛选条件。只取得最新的 100 行。')
      expect(useToast().toasts.value.some((x) => x.type === 'success')).toBe(false)
      click($('[data-test=export-partial-download]'))
      await waitFor(() => blobs.length === 1)
      expect(names[0]).toBe(`调用明细-${from}至${to}-不完整.csv`)
      expect((await readBlob(blobs[0])).trim().split('\r\n')).toHaveLength(101)
    })

    it('more than one cursor page: every row once, each request continuing from the page before', async () => {
      // a range that holds every mock record (they reach back seven times 24 hours)
      const from = formatDate(new Date(Date.now() - 20 * 86400000))
      const to = formatDate(new Date(Date.now() + 86400000))
      await open('alice@gatex.dev', `/usage/team?range_from=${from}&range_to=${to}`)
      const before = recordCalls().length
      click($('[data-test=export]'))
      await waitFor(() => blobs.length === 1)
      const calls = recordCalls().slice(before)
      expect(calls).toHaveLength(2) // 2 members x 57 records, 100 a page
      expect(calls.every((c) => c.params.start === from && c.params.end === to)).toBe(true)
      expect(names[0]).toBe(`调用明细-${from}至${to}.csv`)
      expect(calls[1].params.cursor).toBeTruthy()
      const lines = (await readBlob(blobs[0])).trim().split('\r\n')
      expect(lines).toHaveLength(115)
      await waitFor(() => useToast().toasts.value.some((x) => x.message === '已导出 114 行'))
    })
  })
})


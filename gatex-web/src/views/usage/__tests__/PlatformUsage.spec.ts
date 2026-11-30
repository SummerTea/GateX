import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import { listPlatformUsageRecords } from '@/api/usageRecords'
import { collectUsageRows } from '../usageExport'
import { countVisible } from '../fitFilter'
import { defaultSettings, defaultWidth, moved, sanitise } from '../platformColumns'
import { badBound, effectiveInstants, parseWallSeconds, platformUsageFields, wallProblem, wallSeconds, type PlatformUsageFilterValues } from '../usageFilters'
import { platformUsageSource } from '../usageSource'
import { $, $$, click, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'
import { cellsOf, headers, openUsage, tableRows } from './usageHelpers'

vi.setConfig({ testTimeout: 20000 })

let page: Awaited<ReturnType<typeof openUsage>>
let con: ReturnType<typeof spyConsole>
const calls = () => page.get(/^\/gatex\/admin\/usage-records$/)
const last = () => calls()[calls().length - 1].params as Record<string, unknown>
const errorCalls = () => page.get(/^\/admin\/ops\/request-errors$/)

async function open(url = '/usage/all', setup?: () => void | Promise<void>) {
  page = await openUsage('admin@gatex.dev', url, 0, setup)
  await waitFor(() => tableRows().length > 0 || !!$('[data-test=list-error], [data-test=list-empty], [data-test=list-no-results]'))
  await flushPromises()
  return page
}
const col = (name: string) => headers().indexOf(name)
const field = (test: string) => $(`[data-test=${test}]`)!
const pick = async (test: string, label: string) => {
  click(field(test).querySelector('.select-trigger'))
  await waitFor(() => $$('[role=option]').some((o) => o.textContent!.trim() === label))
  click($$('[role=option]').find((o) => o.textContent!.trim() === label))
  await flushPromises()
}
const search = async () => {
  click($('[data-test=qf-search]'))
  await flushPromises()
}
const COLUMNS_KEY = 'gatex.usage.platform.columns.v2'
const DEFAULT_HEADERS = ['时间', '用户', '团队', '模型', '密钥', 'Token', '费用', '耗时', '操作']
const ALL_HEADERS = ['时间', '用户', '团队', '模型', '上游模型', '密钥', '上游账号', '分组', '类型', '计费', 'Token', '费用', '首字', '耗时', '来源 IP', '操作']
/** Setup of `open`: every column shown (the login of the test helper starts from an empty storage). */
const showAllColumns = () => window.localStorage.setItem(COLUMNS_KEY, JSON.stringify({ hidden: [] }))
const defaults = (): PlatformUsageFilterValues =>
  Object.fromEntries(Object.entries(platformUsageFields).map(([k, c]) => [k, JSON.parse(JSON.stringify(c.default))])) as PlatformUsageFilterValues

beforeEach(() => {
  con = spyConsole()
  try {
    window.localStorage.clear()
  } catch {
    /* no storage */
  }
})
afterEach(() => {
  page?.cap.stop()
  con.restore()
  cleanup()
})

describe('调用明细 · 全平台 (GET /gatex/admin/usage-records)', () => {
  it('opens on the last 24 hours, newest first, with the count on the first page; no stats strip', async () => {
    await open()
    expect(calls()).toHaveLength(1)
    const p = last()
    expect(p).toMatchObject({ sort_order: 'desc', page_size: 20, with_total: 1 })
    expect(Date.parse(String(p.end)) - Date.parse(String(p.start))).toBe(24 * 3600 * 1000)
    expect(Math.abs(Date.parse(String(p.end)) - Date.now())).toBeLessThan(5000)
    for (const k of ['team_id', 'user_id', 'account_id', 'group_id', 'client_ip', 'request_type', 'billing_mode', 'upstream_model_mismatch', 'cursor']) expect(p).not.toHaveProperty(k)
    expect($('[data-test=usage-stats]')).toBeNull()
    expect(page.get(/^\/admin\/usage(\/stats)?$/)).toHaveLength(0)
    expect(page.get(/native-users\/resolve/)).toHaveLength(0) // the server names member and team
  })

  it('the table: the default columns fit the window, one Token cell, the person and team by name', async () => {
    await open()
    expect(headers()).toEqual(DEFAULT_HEADERS)
    const rows = tableRows().map(cellsOf)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((c) => !/^(rd|platform|mkt|root)-/.test(c[col('用户')]))).toBe(true)
    expect(rows.some((c) => c[col('团队')] === '平台组')).toBe(true)
    expect(rows.every((c) => /^↑[\d,]+ ?↓[\d,]+$/.test(c[col('Token')]))).toBe(true)
    cleanup()
    page.cap.stop()
    // the upstream side is one click away in 列设置
    await open('/usage/all', showAllColumns)
    expect(headers()).toEqual(ALL_HEADERS)
    expect(tableRows().map(cellsOf).every((c) => /^(Claude 标准|OpenAI 标准|Gemini 实验)$/.test(c[col('分组')]))).toBe(true)
  })

  it('the mismatch marker is the stored flag the filter reads, not a comparison of names', async () => {
    await open('/usage/all?mismatch=1')
    expect(last()).toMatchObject({ upstream_model_mismatch: 'true' })
    const rows = tableRows().map(cellsOf)
    expect(rows.length).toBeGreaterThan(0)
    const title = /^上游返回的模型是 \S+-fallback，与发送的不一致$/
    // 上游模型 is hidden by default: the model cell carries the marker, with the model the upstream answered with
    expect($$('[data-test=model-mismatch]')).toHaveLength(rows.length)
    expect($$('[data-test=model-mismatch]').every((e) => title.test(e.getAttribute('title')!))).toBe(true)
    cleanup()
    page.cap.stop()
    // with 上游模型 shown, that column carries it instead
    await open('/usage/all?mismatch=1', showAllColumns)
    expect($$('[data-test=upstream-mismatch]')).toHaveLength(tableRows().length)
    expect($$('[data-test=upstream-mismatch]').every((e) => title.test(e.getAttribute('title')!))).toBe(true)
    expect($$('[data-test=model-mismatch]')).toHaveLength(0)
    cleanup()
    page.cap.stop()
    // a mapped (dated) upstream model whose answer matched is not a mismatch, so it is not marked
    await open('/usage/all?mismatch=0', showAllColumns)
    const mapped = tableRows()
      .map(cellsOf)
      .filter((c) => c[col('上游模型')] !== '-' && c[col('上游模型')] !== c[col('模型')])
    expect(mapped.length).toBeGreaterThan(0)
    expect($$('[data-test=upstream-mismatch], [data-test=model-mismatch]')).toHaveLength(0)
  })

  it('Token and cost split on hover', async () => {
    await open()
    const tokens = $('[data-test=tokens-breakdown]')!.textContent!.replace(/\s+/g, '')
    expect(tokens).toMatch(/^输入[\d,]+输出[\d,]+缓存写入[\d,]+缓存读取[\d,]+合计[\d,]+$/)
    const cost = $('[data-test=cost-breakdown]')!.textContent!.replace(/\s+/g, '')
    expect(cost).toMatch(/^输入\$[\d.]+输出\$[\d.]+缓存写入\$[\d.]+缓存读取\$[\d.]+标准费用\$[\d.]+倍率×[\d.]+实际费用\$[\d.]+$/)
  })

  it('a filter edits the draft only: 搜索 applies it, and 更多筛选 counts the applied filters it hides', async () => {
    await open('/usage/all', showAllColumns)
    await pick('account-filter', 'anthropic-pool')
    await pick('mode-filter', '按 Token')
    expect(calls()).toHaveLength(1)
    // what is typed is not in force yet: no count, and no field is outlined (AIStack marks nothing)
    expect($('[data-test=qf-badge]')).toBeNull()
    expect($$('.fit-active')).toHaveLength(0)
    await search()
    await waitFor(() => calls().length === 2)
    expect(last()).toMatchObject({ account_id: 2, billing_mode: 'token', with_total: 1 })
    // the rows of the second answer, not whatever was on screen before it
    await waitFor(() => field('usage-table').getAttribute('aria-busy') === 'false' && tableRows().length > 0)
    expect(tableRows().every((r) => cellsOf(r)[col('上游账号')] === 'anthropic-pool')).toBe(true)
    // jsdom measures nothing: the row holds the first four fields, the rest are under 更多筛选
    expect($('[data-test=qf-badge]')!.textContent!.trim()).toBe('2')
    expect(page.router.currentRoute.value.query).toMatchObject({ account: '2', mode: 'token' })
  })

  it('更多筛选 opens in the flow under the row, so the table header stays in view', async () => {
    await open()
    click($('[data-test=qf-more]'))
    await flushPromises()
    const more = field('fit-filter-more')
    expect(more.style.display).not.toBe('none')
    expect(more.className).not.toMatch(/\babsolute\b|\bfixed\b/)
    // working in the table does not close it
    click($$('[data-test=usage-table] thead th')[1])
    await flushPromises()
    expect(more.style.display).not.toBe('none')
    click($('[data-test=qf-more]'))
    await flushPromises()
    expect(more.style.display).toBe('none')
  })

  it('every filter of a deep link reaches the server', async () => {
    await open(
      '/usage/all?time_from=2026-11-20T08:00:00&time_to=2026-11-21T09:30:15&team=2&user=1004&key=7&model=gpt-4o&request=req_x&account=1&group=2&ip=10.24.4.10&type=stream&billing=0&mode=token&mismatch=1&dur_min=100&dur_max=5000&ttft_min=0&ttft_max=800&tok_min=10&tok_max=4000&sort_order=asc&sort_by=created_at'
    )
    expect(last()).toMatchObject({
      start: parseWallSeconds('2026-11-20T08:00:00')!.toISOString(),
      // the chosen end is inclusive to the second; the server's end is exclusive
      end: new Date(parseWallSeconds('2026-11-21T09:30:15')!.getTime() + 1000).toISOString(),
      team_id: 2,
      subtree: 1,
      user_id: 1004,
      api_key_id: 7,
      model: 'gpt-4o',
      request_id: 'req_x',
      account_id: 1,
      group_id: 2,
      client_ip: '10.24.4.10',
      request_type: 'stream',
      billing_type: 0,
      billing_mode: 'token',
      upstream_model_mismatch: 'true',
      duration_min: 100,
      duration_max: 5000,
      first_token_min: 0,
      first_token_max: 800,
      tokens_min: 10,
      tokens_max: 4000,
      sort_order: 'asc'
    })
  })

  it('a team reads its subtree; a non-member row has no person or team', async () => {
    await open('/usage/all?team=2')
    expect(last()).toMatchObject({ team_id: 2, subtree: 1 })
    const teams = tableRows().map((r) => cellsOf(r)[col('团队')])
    expect(teams.every((x) => /^(研发中心|平台组)/.test(x))).toBe(true)
    expect(teams.some((x) => x.startsWith('平台组'))).toBe(true) // the descendant team
    cleanup()
    page.cap.stop()
    await open('/usage/all?user=7001')
    const rows = tableRows().map(cellsOf)
    expect(rows.length).toBeGreaterThan(0)
    // the address alone, no caption under it; 非成员 is on hover
    expect(rows.every((c) => c[col('用户')] === 'svc-batch@upstream.invalid' && c[col('团队')] === '-')).toBe(true)
    expect($$('[data-test=non-member]').every((e) => e.getAttribute('title') === 'svc-batch@upstream.invalid（非成员）')).toBe(true)
  })

  it('a malformed address or an inverted range is not sent', async () => {
    await open()
    // GxInput puts its attributes on the <input> itself
    setInput(field('ip-filter') as HTMLInputElement, '10.1')
    await flushPromises()
    await search()
    expect(calls()).toHaveLength(1)
    expect(document.body.textContent).toContain('来源 IP 需为完整的 IPv4 或 IPv6 地址')
    setInput(field('ip-filter') as HTMLInputElement, '2001:db8::17')
    const [lo, hi] = field('tokens-filter').querySelectorAll('input')
    setInput(lo as HTMLInputElement, '500')
    setInput(hi as HTMLInputElement, '100')
    await search()
    expect(calls()).toHaveLength(1)
    // what is typed stays as typed, and a bound the server would refuse is marked here
    for (const bad of ['-5', '1.5', String(2 ** 40 + 1)]) {
      setInput(hi as HTMLInputElement, bad)
      await flushPromises()
      expect((hi as HTMLInputElement).value).toBe(bad)
      expect(field('tokens-filter').querySelector('[data-test=bounds-problem]')).not.toBeNull()
      await search()
      expect(calls()).toHaveLength(1)
    }
    setInput(hi as HTMLInputElement, '9000')
    await flushPromises()
    expect(field('tokens-filter').querySelector('[data-test=bounds-problem]')).toBeNull()
    await search()
    await waitFor(() => calls().length === 2)
    expect(last()).toMatchObject({ client_ip: '2001:db8::17', tokens_min: 500, tokens_max: 9000 })
  })

  it('the time picker: presets and a window to the second', async () => {
    await open()
    click(field('time-filter'))
    await waitFor(() => !!$('[data-test=time-panel]'))
    click($('[data-test=time-preset-yesterday]'))
    await flushPromises()
    // both ends inclusive: yesterday ends at its last second
    expect(field('time-filter').textContent).toMatch(/\d{4}-\d{2}-\d{2} 00:00:00 ~ \d{4}-\d{2}-\d{2} 23:59:59/)
    await search()
    await waitFor(() => calls().length === 2)
    expect(Date.parse(String(last().end)) - Date.parse(String(last().start))).toBeGreaterThanOrEqual(23 * 3600 * 1000)
    expect(new Date(String(last().start)).getHours()).toBe(0)
    expect(new Date(String(last().end)).getHours()).toBe(0) // sent as the following midnight, exclusive

    click(field('time-filter'))
    await waitFor(() => !!$('[data-test=time-panel]'))
    setInput($<HTMLInputElement>('[data-test=time-from]'), '2026-11-20T08:00:05')
    setInput($<HTMLInputElement>('[data-test=time-to]'), '2026-11-20T08:00:01')
    click($('[data-test=time-apply]'))
    await flushPromises()
    expect($('[data-test=time-panel] [role=alert]')!.textContent).toBeTruthy()
    setInput($<HTMLInputElement>('[data-test=time-to]'), '2026-11-21T10:15:30')
    click($('[data-test=time-apply]'))
    await flushPromises()
    expect($('[data-test=time-panel]')).toBeNull()
    expect(field('time-filter').textContent).toContain('2026-11-20 08:00:05 ~ 2026-11-21 10:15:30')
    await search()
    await waitFor(() => calls().length === 3)
    expect(last()).toMatchObject({ start: parseWallSeconds('2026-11-20T08:00:05')!.toISOString(), end: new Date(parseWallSeconds('2026-11-21T10:15:30')!.getTime() + 1000).toISOString() })

    // from = to is one second
    click(field('time-filter'))
    await waitFor(() => !!$('[data-test=time-panel]'))
    setInput($<HTMLInputElement>('[data-test=time-from]'), '2026-11-20T08:00:05')
    setInput($<HTMLInputElement>('[data-test=time-to]'), '2026-11-20T08:00:05')
    click($('[data-test=time-apply]'))
    await flushPromises()
    expect($('[data-test=time-panel]')).toBeNull()
    await search()
    await waitFor(() => calls().length === 4)
    expect(Date.parse(String(last().end)) - Date.parse(String(last().start))).toBe(1000)
  })

  it('搜索 freezes an open window: every page of the query, and the way back, carry the same instants', async () => {
    const t0 = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    try {
      await open(`/usage/all?time_from=${wallSeconds(new Date(t0 - 30 * 86400000))}`)
      await waitFor(() => !!$('[data-test=pager-next]'))
      const p1 = { start: last().start, end: last().end }
      expect(Date.parse(String(p1.end))).toBe(Math.floor(t0 / 1000) * 1000)
      vi.setSystemTime(t0 + 90_000)
      click($('[data-test=pager-next]'))
      await waitFor(() => calls().length === 2)
      expect(last().cursor).toBeTruthy()
      expect(last()).toMatchObject(p1)
      await waitFor(() => field('usage-table').getAttribute('aria-busy') === 'false')
      vi.setSystemTime(t0 + 180_000)
      click($('[data-test=pager-prev]'))
      await waitFor(() => calls().length === 3)
      expect(last()).toMatchObject(p1)
      await waitFor(() => field('usage-table').getAttribute('aria-busy') === 'false')
      // 搜索 applies the query again: the window is resolved anew
      await search()
      await waitFor(() => calls().length === 4)
      expect(Date.parse(String(last().end))).toBe(Math.floor((t0 + 180_000) / 1000) * 1000)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cursor paging: the count only on the first page, back and forth', async () => {
    await open(`/usage/all?time_from=${wallSeconds(new Date(Date.now() - 30 * 86400000))}`)
    await waitFor(() => !!$('[data-test=pager-next]'))
    // The mock's times follow the clock, so a page is told by the rows' other cells.
    const sig = () => tableRows().map((r) => cellsOf(r).slice(1).join('|')).join('\n')
    const first = sig()
    click($('[data-test=pager-next]'))
    await waitFor(() => calls().length === 2)
    expect(last().cursor).toBeTruthy()
    expect(last()).not.toHaveProperty('with_total')
    await waitFor(() => tableRows().length > 0 && sig() !== first)
    click($('[data-test=pager-prev]'))
    await waitFor(() => calls().length === 3)
    expect(last()).toHaveProperty('with_total') // the first page again: the count is asked again
    await waitFor(() => tableRows().length > 0 && sig() === first)
  })

  it('the time header sorts oldest first and back', async () => {
    await open()
    click($$('[data-test=usage-table] thead th')[0])
    await waitFor(() => calls().length === 2)
    expect(last()).toMatchObject({ sort_order: 'asc', with_total: 1 })
    click($$('[data-test=usage-table] thead th')[0])
    await waitFor(() => calls().length === 3)
    expect(last()).toMatchObject({ sort_order: 'desc' })
  })

  it('column settings: show, hide, reorder by keyboard, reset; kept in this browser', async () => {
    await open()
    click($('[data-test=column-settings]'))
    await waitFor(() => !!$('[data-test=column-panel]'))
    // the upstream side and 首字 are off by default, one click away
    for (const k of ['upstream', 'account', 'group', 'kind', 'ttft', 'billing', 'ip']) expect($<HTMLInputElement>(`[data-test=column-toggle-${k}]`)!.checked).toBe(false)
    click($('[data-test=column-toggle-upstream]'))
    await flushPromises()
    expect(headers()).toContain('上游模型')
    click($('[data-test=column-toggle-cost]'))
    await flushPromises()
    expect(headers()).not.toContain('费用')
    $('[data-test=column-move-team]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    await flushPromises()
    expect(headers().slice(0, 3)).toEqual(['时间', '团队', '用户'])
    expect($<HTMLInputElement>('[data-test=column-toggle-time]')!.disabled).toBe(true)
    const stored = JSON.parse(window.localStorage.getItem(COLUMNS_KEY)!)
    expect(stored.hidden).toContain('cost')
    expect(stored.hidden).not.toContain('upstream')
    expect(stored.order.slice(0, 3)).toEqual(['time', 'team', 'user'])

    // A new visit reads them back (the login of the test helper starts from an empty storage: put them back first).
    cleanup()
    page.cap.stop()
    await open('/usage/all', () => window.localStorage.setItem(COLUMNS_KEY, JSON.stringify(stored)))
    expect(headers().slice(0, 3)).toEqual(['时间', '团队', '用户'])
    expect(headers()).toContain('上游模型')
    expect(headers()).not.toContain('费用')
    click($('[data-test=column-settings]'))
    await waitFor(() => !!$('[data-test=column-reset]'))
    click($('[data-test=column-reset]'))
    await flushPromises()
    expect(headers()).toEqual(DEFAULT_HEADERS)
  })

  it('settings stored under the old wide default set are not read back', async () => {
    const v1 = { order: ['time', 'user', 'team', 'model', 'upstream', 'key', 'account', 'group', 'kind', 'billing', 'tokens', 'cost', 'ttft', 'duration', 'ip', 'actions'], hidden: ['billing', 'ip'], widths: { model: 300 } }
    await open('/usage/all', () => window.localStorage.setItem('gatex.usage.platform.columns.v1', JSON.stringify(v1)))
    expect(headers()).toEqual(DEFAULT_HEADERS)
    expect(($('[data-test=resize-model]')!.parentElement as HTMLElement).style.width).toBe('132px')
  })

  it('a column edge is dragged (or moved with ←/→) to a new width, which is kept', async () => {
    await open()
    const handle = $('[data-test=resize-model]')!
    const width = () => (handle.parentElement as HTMLElement).style.width
    expect(width()).toBe('132px')
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()
    expect(width()).toBe('148px')
    expect(handle.getAttribute('aria-valuenow')).toBe('148')
    expect([handle.getAttribute('aria-valuemin'), handle.getAttribute('aria-valuemax')]).toEqual(['56', '640'])
    const stored = () => JSON.parse(window.localStorage.getItem(COLUMNS_KEY) ?? '{"widths":{}}').widths
    expect(stored()).toEqual({ model: 148 })
    // jsdom has no PointerEvent; the handlers read only clientX
    handle.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, bubbles: true }))
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 160 }))
    await flushPromises()
    expect(width()).toBe('208px')
    expect(stored()).toEqual({ model: 148 }) // nothing is written while dragging
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 160 }))
    await flushPromises()
    expect(tableRows()[0].querySelector<HTMLElement>('[data-col=model]')!.style.width).toBe('208px')
    expect(stored()).toEqual({ model: 208 })
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 400 }))
    await flushPromises()
    expect(width()).toBe('208px') // the drag has ended

    // A cancelled pointer ends the drag where it was; a second drag ends the first one.
    handle.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, bubbles: true }))
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 90 }))
    window.dispatchEvent(new MouseEvent('pointercancel'))
    await flushPromises()
    expect(stored()).toEqual({ model: 198 })
    const other = $('[data-test=resize-team]')!
    handle.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, bubbles: true }))
    other.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, bubbles: true }))
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 120 }))
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 120 }))
    await flushPromises()
    expect(stored()).toEqual({ model: 198, team: 116 })
  })

  it('the detail drawer shows the upstream side (account, upstream model and endpoint); its only request is the body read', async () => {
    await open('/usage/all?user=1004')
    const before = page.cap.calls.length
    click($('[data-test=usage-detail]'))
    await waitFor(() => !!$('[data-test=usage-detail-body]'))
    await flushPromises()
    const text = $('[data-test=usage-detail-body]')!.textContent!.replace(/\s+/g, ' ')
    expect(text).toContain('成员：Bob（bob@gatex.dev）')
    expect(text).toContain('团队名称：平台组（platform）')
    expect(text).toContain('platform-bob@gatex.dev')
    expect(text).toMatch(/模型供应商：(openai-main|openai-limited|anthropic-pool|claude-max-oauth|gemini-labs)/)
    expect(text).toContain('供应商模型：')
    expect(text).toContain('上游入口：')
    const calls = page.cap.calls.slice(before).filter((c) => /usage-records/.test(c.url))
    expect(calls.map((c) => c.url)).toEqual([expect.stringMatching(/^\/gatex\/team\/usage-records\/\d+\/body$/)])
  })

  it('the export walks the cursor and asks for the count once', async () => {
    await open()
    const before = calls().length
    const res = await collectUsageRows({ ...platformUsageSource(), maxPageSize: 30 }, { ...defaults(), time: { from: wallSeconds(new Date(Date.now() - 30 * 86400000)), to: '' } })
    const ps = calls().slice(before).map((c) => c.params as Record<string, unknown>)
    expect(ps.length).toBeGreaterThan(2)
    expect(ps.map((c) => c.with_total)).toEqual([1, ...ps.slice(1).map(() => undefined)])
    expect(ps.slice(1).every((c) => typeof c.cursor === 'string')).toBe(true)
    expect(new Set(res.rows.map((r) => r.id)).size).toBe(res.rows.length)
    expect(res.partial).toBe(false)
  })

  it('the export of a listed query keeps its window and its count', async () => {
    await open()
    const t0 = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    try {
      const source = platformUsageSource()
      const f = { ...defaults(), time: { from: wallSeconds(new Date(t0 - 3 * 86400000)), to: '' } }
      const ac = new AbortController()
      await source.list({ page: 1, pageSize: 20, cursor: null, sort: { by: 'created_at', order: 'desc' }, filters: f, signal: ac.signal, fresh: true })
      const listed = { start: last().start, end: last().end }
      vi.setSystemTime(t0 + 120_000)
      const before = calls().length
      const res = await collectUsageRows({ ...source, maxPageSize: 30 }, f)
      const ps = calls().slice(before).map((c) => c.params as Record<string, unknown>)
      expect(ps.length).toBeGreaterThan(1)
      expect(ps.every((p) => p.start === listed.start && p.end === listed.end)).toBe(true)
      expect(res.rows.length).toBeGreaterThan(0)
      // the file is named after the same window, its end the last second in it
      expect(source.range(f).to).toBe(wallSeconds(new Date(Date.parse(String(listed.end)) - 1000)).slice(0, 10))
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the mock follows the server contract', () => {
  const window24 = () => ({ start: new Date(Date.now() - 30 * 86400000).toISOString(), end: new Date().toISOString() })

  it('mismatch, request type, billing mode and the ranges filter the rows', async () => {
    await open()
    const mm = await listPlatformUsageRecords({ ...window24(), upstream_model_mismatch: true, page_size: 100 })
    expect(mm.items.length).toBeGreaterThan(0)
    // the stored flag, as `IS TRUE` / `IS FALSE` read it: a row without one is in neither list
    expect(mm.items.every((r) => r.upstream_model_mismatch === true && r.upstream_response_model !== r.upstream_model)).toBe(true)
    const same = await listPlatformUsageRecords({ ...window24(), upstream_model_mismatch: false, page_size: 100 })
    expect(same.items.length).toBeGreaterThan(0)
    expect(same.items.every((r) => r.upstream_model_mismatch === false)).toBe(true)
    const img = await listPlatformUsageRecords({ ...window24(), billing_mode: 'image', page_size: 100 })
    expect(img.items.length).toBeGreaterThan(0)
    expect(img.items.every((r) => r.billing_mode === 'image' && r.image_count === 2)).toBe(true)
    const fast = await listPlatformUsageRecords({ ...window24(), first_token_max: 300, request_type: 'stream', page_size: 100 })
    expect(fast.items.every((r) => r.request_type === 'stream' && r.first_token_ms !== null && r.first_token_ms <= 300)).toBe(true)
    await expect(listPlatformUsageRecords({ ...window24(), tokens_min: 5, tokens_max: 1 })).rejects.toMatchObject({ status: 400 })
  })

  it('a team administrator is refused', async () => {
    page = await openUsage('alice@gatex.dev', '/usage')
    await expect(listPlatformUsageRecords(window24())).rejects.toMatchObject({ status: 403 })
  })
})

describe('错误请求 · 全平台 (the ops error log)', () => {
  it('lists the failed requests of the last 24 hours and opens the ops detail', async () => {
    page = await openUsage('admin@gatex.dev', '/usage/all?tab=errors')
    await waitFor(() => errorCalls().length === 1 && !!$('[data-test=error-detail]'))
    const p = errorCalls()[0].params as Record<string, unknown>
    expect(p).toMatchObject({ view: 'errors', page: 1, page_size: 20, sort_by: 'created_at', sort_order: 'desc' })
    expect(Date.parse(String(p.end_time)) - Date.parse(String(p.start_time))).toBe(24 * 3600 * 1000)
    expect(calls()).toHaveLength(0)
    click($('[data-test=error-detail]'))
    await waitFor(() => page.get(/^\/admin\/ops\/request-errors\/\d+$/).length === 1)
  })

  it('filters apply on 搜索', async () => {
    page = await openUsage('admin@gatex.dev', '/usage/all?tab=errors')
    await waitFor(() => errorCalls().length === 1)
    await pick('errors-status', '429')
    setInput(field('errors-q') as HTMLInputElement, 'slow')
    expect(errorCalls()).toHaveLength(1)
    await search()
    await waitFor(() => errorCalls().length === 2)
    expect(errorCalls()[1].params).toMatchObject({ status_codes: '429', q: 'slow', page: 1 })
    // the applied filters are in the URL, and a deep link brings them back
    expect(page.router.currentRoute.value.query).toMatchObject({ tab: 'errors', status: '429', q: 'slow' })
    cleanup()
    page.cap.stop()
    page = await openUsage('admin@gatex.dev', '/usage/all?tab=errors&status=502&phase=upstream&owner=provider&view=all&q=x')
    await waitFor(() => errorCalls().length === 1)
    expect(errorCalls()[0].params).toMatchObject({ status_codes: '502', phase: 'upstream', error_owner: 'provider', view: 'all', q: 'x' })
  })

  it('the error type is on hover, the group in its own column (no second lines)', async () => {
    page = await openUsage('admin@gatex.dev', '/usage/all?tab=errors')
    await waitFor(() => !!$('[data-test=error-detail]'))
    const heads = $$('[data-test=errors-table] thead th').map((th) => th.textContent!.trim())
    expect(heads.slice(3, 7)).toEqual(['状态码', '上游账号', '分组', '阶段'])
    // the type used to sit under the phase in monospace
    expect($$('[data-test=errors-table] tbody .font-mono')).toHaveLength(0)
    expect($$('[data-test=error-phase]').some((e) => /^错误类型：/.test(e.getAttribute('title') ?? ''))).toBe(true)
  })

  it('a reload (like paging) keeps the window of the query; an inverted or too long window is not sent', async () => {
    const t0 = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: t0 })
    try {
      // (the mock log has a single page: the retry of a failed load takes the same path as a page change)
      page = await openUsage('admin@gatex.dev', '/usage/all?tab=errors', 0, () =>
        setMockFault({ method: 'GET', path: '/admin/ops/request-errors', status: 500, times: 1, body: { code: 500, message: 'boom' } })
      )
      await waitFor(() => !!$('[data-test=list-error]'))
      const p1 = errorCalls()[0].params as Record<string, unknown>
      expect(Date.parse(String(p1.end_time))).toBe(Math.floor(t0 / 1000) * 1000)
      vi.setSystemTime(t0 + 90_000)
      click($('[data-test=list-error] button'))
      await waitFor(() => errorCalls().length === 2 && !!$('[data-test=error-detail]'))
      expect(errorCalls()[1].params).toMatchObject({ start_time: p1.start_time, end_time: p1.end_time })
      // 搜索 resolves it again
      await search()
      await waitFor(() => errorCalls().length === 3)
      expect(Date.parse(String((errorCalls()[2].params as Record<string, unknown>).end_time))).toBe(Math.floor((t0 + 90_000) / 1000) * 1000)
    } finally {
      vi.useRealTimers()
    }
    cleanup()
    page.cap.stop()
    page = await openUsage('admin@gatex.dev', `/usage/all?tab=errors&time_from=2026-01-01T00:00:00&time_to=2026-11-01T00:00:00`)
    await waitFor(() => !!$('[data-test=list-error]'))
    expect(errorCalls()).toHaveLength(0)
    expect($('[data-test=list-error]')!.textContent).toContain('93')
  })

  it('ops monitoring switched off: the page says so instead of a table', async () => {
    page = await openUsage('admin@gatex.dev', '/usage/all?tab=errors', 0, () =>
      setMockFault({ method: 'GET', path: '/admin/ops/request-errors', status: 404, body: { code: 404, message: 'Ops monitoring is disabled', reason: 'OPS_DISABLED' } })
    )
    await waitFor(() => !!$('[data-test=errors-disabled]'))
    expect($('[data-test=errors-disabled]')!.textContent).toContain('运维监控未开启')
    expect($('[data-test=errors-table]')).toBeNull()
  })
})

describe('pure helpers', () => {
  it('countVisible fits fields at their narrowest, at least one', () => {
    const fs = [{ span: 2 as const }, {}, {}, {}, {}]
    // 1200 - 150 - 8 = 1042 available: 408, +208, +208, +208 = 1032 fits; a fifth (1240) does not
    expect(countVisible(fs, 1200, 150)).toBe(4)
    expect(countVisible(fs, 1200, 170)).toBe(3)
    expect(countVisible(fs, 300, 150)).toBe(1)
    expect(countVisible([], 300, 150)).toBe(0)
  })

  it('the default columns fit the 1158px box of a 1440-wide window', () => {
    // measured in Chrome: the table box is 1158px at 1440 (1482px at 1764); each cell adds 24px of padding (dense)
    // and the time header its sort arrow (~20px)
    const shown = defaultSettings().order.filter((k) => !defaultSettings().hidden.includes(k))
    expect(shown).toEqual(['time', 'user', 'team', 'model', 'key', 'tokens', 'cost', 'duration', 'actions'])
    const natural = shown.reduce((s, k) => s + defaultWidth(k) + 24, 20)
    expect(natural).toBeLessThanOrEqual(1158)
  })

  it('stored column settings are made whole', () => {
    expect(sanitise(null)).toEqual(defaultSettings())
    const s = sanitise({ order: ['actions', 'ip', 'bogus', 'time'], hidden: ['time', 'kind'], widths: { model: 9999, nope: 3, team: 10 } })
    expect(s.order[0]).toBe('time')
    expect(s.order[s.order.length - 1]).toBe('actions')
    expect(s.order[1]).toBe('ip')
    expect(s.hidden).toEqual(['kind'])
    expect(s.widths).toEqual({ model: 640, team: 56 })
    expect(moved(s.order, 'time', 5)).toBe(s.order)
    expect(moved(defaultSettings().order, 'user', 0)[1]).toBe('user')
  })

  it('the window of an open range is the last 24 hours; only a start runs to now', () => {
    const now = new Date('2026-11-26T12:00:00.500Z')
    const w = effectiveInstants({ from: '', to: '' }, now)
    expect(w.to.getTime()).toBe(Date.parse('2026-11-26T12:00:00Z'))
    expect(w.to.getTime() - w.from.getTime()).toBe(86400000)
    const s = effectiveInstants({ from: '2026-11-25T00:00:00', to: '' }, now)
    expect(s.from.getTime()).toBe(parseWallSeconds('2026-11-25T00:00:00')!.getTime())
    expect(s.to.getTime()).toBe(Date.parse('2026-11-26T12:00:00Z'))
    expect(parseWallSeconds('2026-02-30T00:00:00')).toBeNull()
    // a chosen end is inclusive to the second: sent one second later
    const e = effectiveInstants({ from: '2026-11-25T00:00:00', to: '2026-11-25T00:00:00' }, now)
    expect(e.to.getTime() - e.from.getTime()).toBe(1000)
  })

  it('a wall time the clocks skip is told apart from a malformed one', () => {
    const tz = process.env.TZ
    process.env.TZ = 'America/New_York'
    try {
      // 2026-03-08: 02:00 → 03:00
      expect(wallProblem('2026-03-08T02:30:00')).toBe('gap')
      expect(wallProblem('2026-03-08T03:30:00')).toBeNull()
      expect(wallProblem('2026-02-30T00:00:00')).toBe('format')
      expect(wallProblem('2026-03-08 02:30:00')).toBe('format')
    } finally {
      process.env.TZ = tz
    }
    expect(badBound(null)).toBe(false)
    expect([badBound(0), badBound(2 ** 40), badBound(-1), badBound(1.5), badBound(2 ** 40 + 1)]).toEqual([false, false, true, true, true])
  })
})

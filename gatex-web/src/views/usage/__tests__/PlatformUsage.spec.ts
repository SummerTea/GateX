import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import { listPlatformUsageRecords } from '@/api/usageRecords'
import { collectUsageRows } from '../usageExport'
import { countVisible } from '../fitFilter'
import { defaultSettings, moved, sanitise } from '../platformColumns'
import { effectiveInstants, parseWallSeconds, platformUsageFields, wallSeconds, type PlatformUsageFilterValues } from '../usageFilters'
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

  it('the table: AIStack columns, one Token cell, the person and team by name', async () => {
    await open()
    expect(headers()).toEqual(['时间', '用户', '团队', '模型', '上游模型', '密钥', '上游账号', '分组', '类型', 'Token', '费用', '首字', '耗时', '操作'])
    const rows = tableRows().map(cellsOf)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((c) => !/^(rd|platform|mkt|root)-/.test(c[col('用户')]))).toBe(true)
    expect(rows.some((c) => c[col('团队')] === '平台组')).toBe(true)
    expect(rows.every((c) => /^↑[\d,]+ ?↓[\d,]+$/.test(c[col('Token')]))).toBe(true)
    expect(rows.every((c) => /^(Claude 标准|OpenAI 标准|Gemini 实验)$/.test(c[col('分组')]))).toBe(true)
  })

  it('a dated upstream model is a mismatch and is marked', async () => {
    await open('/usage/all?mismatch=1')
    expect(last()).toMatchObject({ upstream_model_mismatch: 'true' })
    const rows = tableRows().map(cellsOf)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((c) => c[col('上游模型')] !== c[col('模型')] && c[col('上游模型')].startsWith(c[col('模型')]))).toBe(true)
    expect($$('[data-test=upstream-mismatch]')).toHaveLength(rows.length)
    expect($$('[data-test=upstream-mismatch]').every((e) => e.getAttribute('title') === '与请求模型不一致')).toBe(true)
  })

  it('Token and cost split on hover', async () => {
    await open()
    const tokens = $('[data-test=tokens-breakdown]')!.textContent!.replace(/\s+/g, '')
    expect(tokens).toMatch(/^输入[\d,]+输出[\d,]+缓存写入[\d,]+缓存读取[\d,]+合计[\d,]+$/)
    const cost = $('[data-test=cost-breakdown]')!.textContent!.replace(/\s+/g, '')
    expect(cost).toMatch(/^输入\$[\d.]+输出\$[\d.]+缓存写入\$[\d.]+缓存读取\$[\d.]+标准费用\$[\d.]+倍率×[\d.]+实际费用\$[\d.]+$/)
  })

  it('a filter edits the draft only: 搜索 applies it, the field is outlined and 更多筛选 counts the hidden ones', async () => {
    await open()
    await pick('account-filter', 'anthropic-pool')
    await pick('mode-filter', '按 Token')
    expect(calls()).toHaveLength(1)
    expect(field('account-filter').parentElement!.classList.contains('fit-active')).toBe(true)
    // jsdom measures nothing: the row holds the first four fields, the rest are under 更多筛选
    expect($('[data-test=qf-badge]')!.textContent!.trim()).toBe('2')
    await search()
    await waitFor(() => calls().length === 2)
    expect(last()).toMatchObject({ account_id: 2, billing_mode: 'token', with_total: 1 })
    await waitFor(() => tableRows().length > 0)
    expect(tableRows().every((r) => cellsOf(r)[col('上游账号')] === 'anthropic-pool')).toBe(true)
    expect(page.router.currentRoute.value.query).toMatchObject({ account: '2', mode: 'token' })
  })

  it('every filter of a deep link reaches the server', async () => {
    await open(
      '/usage/all?time_from=2026-11-20T08:00:00&time_to=2026-11-21T09:30:15&team=2&user=1004&key=7&model=gpt-4o&request=req_x&account=1&group=2&ip=10.24.4.10&type=stream&billing=0&mode=token&mismatch=1&dur_min=100&dur_max=5000&ttft_min=0&ttft_max=800&tok_min=10&tok_max=4000&sort_order=asc&sort_by=created_at'
    )
    expect(last()).toMatchObject({
      start: parseWallSeconds('2026-11-20T08:00:00')!.toISOString(),
      end: parseWallSeconds('2026-11-21T09:30:15')!.toISOString(),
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
    expect(rows.every((c) => /^svc-batch@upstream\.invalid ?非成员$/.test(c[col('用户')]) && c[col('团队')] === '-')).toBe(true)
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
    setInput(hi as HTMLInputElement, '9000')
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
    expect(field('time-filter').textContent).toMatch(/\d{4}-\d{2}-\d{2} 00:00:00 ~ \d{4}-\d{2}-\d{2} 00:00:00/)
    await search()
    await waitFor(() => calls().length === 2)
    expect(Date.parse(String(last().end)) - Date.parse(String(last().start))).toBeGreaterThanOrEqual(23 * 3600 * 1000)
    expect(new Date(String(last().start)).getHours()).toBe(0)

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
    expect(last()).toMatchObject({ start: parseWallSeconds('2026-11-20T08:00:05')!.toISOString(), end: parseWallSeconds('2026-11-21T10:15:30')!.toISOString() })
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

  it('column settings: hide, reorder by keyboard, reset; kept in this browser', async () => {
    await open()
    click($('[data-test=column-settings]'))
    await waitFor(() => !!$('[data-test=column-panel]'))
    click($('[data-test=column-toggle-upstream]'))
    await flushPromises()
    expect(headers()).not.toContain('上游模型')
    // 来源 IP is off by default
    click($('[data-test=column-toggle-ip]'))
    await flushPromises()
    expect(headers()).toContain('来源 IP')
    $('[data-test=column-move-team]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    await flushPromises()
    expect(headers().slice(0, 3)).toEqual(['时间', '团队', '用户'])
    expect($<HTMLInputElement>('[data-test=column-toggle-time]')!.disabled).toBe(true)
    const stored = JSON.parse(window.localStorage.getItem('gatex.usage.platform.columns.v1')!)
    expect(stored.hidden).toContain('upstream')
    expect(stored.order.slice(0, 3)).toEqual(['time', 'team', 'user'])

    // A new visit reads them back (the login of the test helper starts from an empty storage: put them back first).
    cleanup()
    page.cap.stop()
    await open('/usage/all', () => window.localStorage.setItem('gatex.usage.platform.columns.v1', JSON.stringify(stored)))
    expect(headers().slice(0, 3)).toEqual(['时间', '团队', '用户'])
    expect(headers()).not.toContain('上游模型')
    click($('[data-test=column-settings]'))
    await waitFor(() => !!$('[data-test=column-reset]'))
    click($('[data-test=column-reset]'))
    await flushPromises()
    expect(headers()).toEqual(['时间', '用户', '团队', '模型', '上游模型', '密钥', '上游账号', '分组', '类型', 'Token', '费用', '首字', '耗时', '操作'])
  })

  it('a column edge is dragged (or moved with ←/→) to a new width, which is kept', async () => {
    await open()
    const handle = $('[data-test=resize-model]')!
    const width = () => (handle.parentElement as HTMLElement).style.width
    expect(width()).toBe('168px')
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flushPromises()
    expect(width()).toBe('184px')
    // jsdom has no PointerEvent; the handlers read only clientX
    handle.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, bubbles: true }))
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 160 }))
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 160 }))
    await flushPromises()
    expect(width()).toBe('244px')
    expect(tableRows()[0].querySelector<HTMLElement>('[data-col=model]')!.style.width).toBe('244px')
    expect(JSON.parse(window.localStorage.getItem('gatex.usage.platform.columns.v1')!).widths).toEqual({ model: 244 })
  })

  it('the detail drawer shows the upstream side (account, upstream model and endpoint) without a request', async () => {
    await open('/usage/all?user=1004')
    const before = page.cap.calls.length
    click($('[data-test=usage-detail]'))
    await waitFor(() => !!$('[data-test=usage-detail-body]'))
    await flushPromises()
    const text = $('[data-test=usage-detail-body]')!.textContent!.replace(/\s+/g, ' ')
    expect(text).toContain('Bob（bob@gatex.dev）')
    expect(text).toContain('平台组（platform）')
    expect(text).toContain('platform-bob@gatex.dev')
    expect(text).toMatch(/上游账号 ?(openai-main|openai-limited|anthropic-pool|claude-max-oauth|gemini-labs)/)
    expect(text).toContain('上游模型')
    expect(page.cap.calls.slice(before).filter((c) => /usage-records/.test(c.url))).toHaveLength(0)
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
})

describe('the mock follows the server contract', () => {
  const window24 = () => ({ start: new Date(Date.now() - 30 * 86400000).toISOString(), end: new Date().toISOString() })

  it('mismatch, request type, billing mode and the ranges filter the rows', async () => {
    await open()
    const mm = await listPlatformUsageRecords({ ...window24(), upstream_model_mismatch: true, page_size: 100 })
    expect(mm.items.length).toBeGreaterThan(0)
    expect(mm.items.every((r) => r.upstream_model !== null && r.upstream_model !== r.model)).toBe(true)
    const same = await listPlatformUsageRecords({ ...window24(), upstream_model_mismatch: false, page_size: 100 })
    expect(same.items.every((r) => r.upstream_model === null || r.upstream_model === r.model)).toBe(true)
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
  })

  it('ops monitoring switched off says so', async () => {
    page = await openUsage('admin@gatex.dev', '/usage/all?tab=errors', 0, () =>
      setMockFault({ method: 'GET', path: '/admin/ops/request-errors', status: 404, body: { code: 404, message: 'Ops monitoring is disabled', reason: 'OPS_DISABLED' } })
    )
    await waitFor(() => document.body.textContent!.includes('运维监控已关闭，错误请求不可查看。'))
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
  })
})

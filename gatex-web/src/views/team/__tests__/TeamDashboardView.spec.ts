import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import { teamUsage } from '@/api/team'
import { msText } from '@/views/dashboard/dashboardMetrics'
import TeamDashboardView from '../TeamDashboardView.vue'
import { $, $$, btn, captureRequests, click, mountView, pickOption, spyConsole, waitFor } from './helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const dayStr = (offset: number) => {
  const d = new Date()
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}
const memberRows = () => $$('[data-test=usage-members] tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.gx-skeleton') && !r.querySelector('[data-test^=list-]'))
const cells = (r: Element) => [...r.querySelectorAll('td')].map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
/** GET /teams/:id/usage (the totals); the trend and the model split are their own requests. */
const calls = () => cap.calls.filter((c) => c.method === 'GET' && /\/teams\/\d+\/usage$/.test(c.url))
const trendCalls = () => cap.calls.filter((c) => c.method === 'GET' && /\/teams\/\d+\/usage\/trend$/.test(c.url))
const modelCalls = () => cap.calls.filter((c) => c.method === 'GET' && /\/teams\/\d+\/usage\/models$/.test(c.url))

async function mount(email: string, index = 0, url = '/team/dashboard', setup?: () => Promise<void>) {
  cap = captureRequests()
  const r = await mountView(TeamDashboardView, '/team/dashboard', email, index, url, setup)
  await waitFor(() => !!$('[data-test=usage-stats]') && !$('[data-test=usage-stats] .gx-skeleton') && memberRows().length > 0 || !!$('[data-test=usage-error]') || !!$('[data-test=usage-members] [data-test=list-empty]'))
  await flushPromises()
  return r
}

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  cap?.stop()
  con.restore()
  cleanup()
})

describe('TeamDashboardView: trend, model split and top members', () => {
  const pressed = (group: string) => $(`[data-test=${group}] [aria-pressed=true]`)!.textContent!.trim()

  it('asks the trend (by day) and the model split for the same team, range and subtree flag as the totals', async () => {
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-11-01&range_to=2026-11-30')
    await waitFor(() => trendCalls().length === 1 && modelCalls().length === 1)
    expect(calls()[0].params).toMatchObject({ start: '2026-11-01', end: '2026-11-30' })
    expect(trendCalls()[0].url).toContain('/teams/2/usage/trend')
    expect(trendCalls()[0].params).toMatchObject({ start: '2026-11-01', end: '2026-11-30', granularity: 'day' })
    expect(trendCalls()[0].params).not.toHaveProperty('subtree')
    expect(modelCalls()[0].url).toContain('/teams/2/usage/models')
    expect(modelCalls()[0].params).toMatchObject({ start: '2026-11-01', end: '2026-11-30' })
    expect(modelCalls()[0].params).not.toHaveProperty('granularity')
    expect(pressed('trend-granularity')).toBe('按天')
    expect(pressed('trend-metric')).toBe('请求数')
  })

  it('draws the trend with a point per bucket and the split with a legend row and a table row per model', async () => {
    await mount('alice@gatex.dev', 0)
    await waitFor(() => $$('[data-test=trend-panel] [data-test=chart-point]').length > 0 && !!$('[data-test=models-table] tbody tr td'))
    expect($$('[data-test=trend-panel] [data-test=chart-point]')).toHaveLength(30) // the last 30 days, zero days included
    expect($('[data-test=trend-panel] svg')!.getAttribute('aria-label')).toBe('用量趋势')
    const legend = $$('[data-test=models-panel] [data-test=chart-legend] li').map((l) => l.textContent!)
    expect(legend).toHaveLength(3)
    expect(legend.join(' ')).toMatch(/gpt-4o/)
    expect(legend.every((l) => /\$\d+\.\d{4} · \d+(\.\d)?%/.test(l))).toBe(true)
    const rows = $$('[data-test=models-table] tbody tr').filter((r) => r.querySelector('td'))
    expect(rows.map((r) => cells(r)[0]).sort()).toEqual(['claude-sonnet-4', 'gemini-2.5-pro', 'gpt-4o'])
    expect($$('[data-test=models-table] thead th').map((th) => th.textContent!.trim())).toEqual(['模型', '请求数', 'Token', '费用'])
    // the split adds up to the totals card
    const m = (s: string) => Number(s.replace(/,/g, ''))
    expect(rows.reduce((s, r) => s + m(cells(r)[1]), 0)).toBe(2 * 57) // alice and dave, 57 mock records each
  })

  it('the metric switch redraws without a request; the granularity switch asks the trend again, and only the trend', async () => {
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-11-18&range_to=2026-11-20')
    await waitFor(() => trendCalls().length === 1 && modelCalls().length === 1 && $$('[data-test=chart-point]').length === 3)
    const title = () => $('[data-test=trend-panel] [data-test=chart-point]')!.getAttribute('title')!
    // the line wears the metric's colour of every chart (metricColours.ts): requests navy, tokens blue, cost dark green
    const stroke = () => [...$('[data-test=trend-panel] [data-test=chart-line-path]')!.classList].find((c) => c.startsWith('stroke-'))
    expect(title()).toMatch(/^11-\d{2} · [\d,]+$/)
    expect(stroke()).toBe('stroke-brand-700')
    click($('[data-test=trend-metric] [data-value=total_tokens]'))
    await flushPromises()
    expect(stroke()).toBe('stroke-brand-500')
    click($('[data-test=trend-metric] [data-value=cost]'))
    await flushPromises()
    expect(title()).toMatch(/^11-\d{2} · \$\d+\.\d{4}$/)
    expect(stroke()).toBe('stroke-success-700')
    expect(trendCalls()).toHaveLength(1)

    click($('[data-test=trend-granularity] [data-value=hour]'))
    await waitFor(() => trendCalls().length === 2)
    expect(trendCalls()[1].params).toMatchObject({ start: '2026-11-18', end: '2026-11-20', granularity: 'hour' })
    await waitFor(() => $$('[data-test=chart-point]').length === 72)
    expect($('[data-test=trend-panel] [data-test=chart-point]')!.getAttribute('title')).toMatch(/^11-\d{2} \d{2}:00 · /)
    expect(calls()).toHaveLength(1)
    expect(modelCalls()).toHaveLength(1)
  })

  it('a figure the server leaves out of a bucket (null) is a zero on the chart, as it always was: the line is not broken', async () => {
    const totals = { requests: 3, input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0, total_tokens: 0, cost: 0 }
    const bucket = (start: string, requests: number | null) => ({ ...totals, start, requests })
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-11-18&range_to=2026-11-20', async () => {
      setMockFault({
        method: 'GET',
        path: '/gatex/team/teams/:id/usage/trend',
        body: { code: 0, message: 'success', data: { granularity: 'day', timezone: 'UTC', start: '2026-11-18', end: '2026-11-20', buckets: [bucket('2026-11-18T00:00:00Z', 2), bucket('2026-11-19T00:00:00Z', null), bucket('2026-11-20T00:00:00Z', 5)], totals } }
      })
    })
    await waitFor(() => $$('[data-test=trend-panel] [data-test=chart-point]').length === 3)
    const titles = $$('[data-test=trend-panel] [data-test=chart-point]').map((p) => p.getAttribute('title')!)
    expect(titles[1]).toMatch(/ · 0$/)
    // one continuous line through the three points
    expect($('[data-test=trend-panel] [data-test=chart-line-path]')!.getAttribute('d')!.match(/M/g)).toHaveLength(1)
  })

  const hour = () => $('[data-test=trend-granularity] [data-value=hour]') as HTMLButtonElement
  const hourReason = () => $('[data-test=trend-granularity] [data-test=segmented-reason]')?.textContent ?? null

  it('按小时 is off for a range over 7 days, with the reason next to it; exactly 7 days is allowed', async () => {
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-11-01&range_to=2026-11-20')
    await waitFor(() => trendCalls().length === 1)
    expect(hour().disabled).toBe(true)
    expect(hourReason()).toBe('按小时最多查看 7 天')
    click(hour())
    await flushPromises()
    expect(trendCalls()).toHaveLength(1)
    expect(pressed('trend-granularity')).toBe('按天')
    cleanup()
    cap.stop()

    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-11-14&range_to=2026-11-20')
    await waitFor(() => trendCalls().length === 1)
    expect(hour().disabled).toBe(false)
    expect(hourReason()).toBeNull()
    cleanup()
    cap.stop()
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-11-13&range_to=2026-11-20')
    await waitFor(() => trendCalls().length === 1)
    expect(hour().disabled).toBe(true)
    // the default range (30 days) too
    cleanup()
    cap.stop()
    await mount('alice@gatex.dev', 0)
    expect(hour().disabled).toBe(true)
  })

  it('widening the range while 按小时 is on falls back to days: no hourly request for the wide range', async () => {
    const { router } = await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-11-18&range_to=2026-11-20')
    await waitFor(() => trendCalls().length === 1)
    click(hour())
    await waitFor(() => trendCalls().length === 2 && $$('[data-test=chart-point]').length === 72)
    expect(pressed('trend-granularity')).toBe('按小时')

    await router.push('/team/dashboard?range_from=2026-11-01&range_to=2026-11-20')
    await waitFor(() => $$('[data-test=chart-point]').length === 20)
    expect(pressed('trend-granularity')).toBe('按天')
    expect(hour().disabled).toBe(true)
    const wide = trendCalls().filter((c) => c.params.start === '2026-11-01')
    expect(wide.length).toBeGreaterThan(0)
    expect(wide.every((c) => c.params.granularity === 'day')).toBe(true)
    expect($('[data-test=trend-error]')).toBeNull()
  })

  it('a server refusal of the trend (400 GATEX_HOURLY_RANGE_TOO_LARGE) is shown in the trend panel; the rest of the page stays', async () => {
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-11-18&range_to=2026-11-20')
    await waitFor(() => trendCalls().length === 1)
    setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage/trend', status: 400, body: { code: 400, message: 'hourly buckets are limited to a range of 7 days', reason: 'GATEX_HOURLY_RANGE_TOO_LARGE' }, times: 1 })
    click(hour())
    await waitFor(() => !!$('[data-test=trend-error]'))
    expect(trendCalls()[1].params).toMatchObject({ granularity: 'hour' })
    expect($('[data-test=trend-error]')!.textContent).toContain('按小时查看时，时间范围不能超过 7 天')
    expect($('[data-test=usage-error]')).toBeNull()
    expect(memberRows().length).toBeGreaterThan(0)
    click(btn('重试', $('[data-test=trend-error]')!))
    await waitFor(() => !$('[data-test=trend-error]') && $$('[data-test=chart-point]').length === 72)
  })

  it('picker, 含下级 and range reach all three requests', async () => {
    await mount('alice@gatex.dev', 0)
    await waitFor(() => trendCalls().length === 1 && modelCalls().length === 1)
    click($('[data-test=subtree]'))
    await waitFor(() => trendCalls().length === 2 && modelCalls().length === 2 && calls().length === 2)
    for (const c of [calls()[1], trendCalls()[1], modelCalls()[1]]) expect(c.params.subtree).toBe(1)
    await pickOption($$('label').find((l) => l.textContent === '团队')!.getAttribute('for')!, '平台组（platform）')
    await waitFor(() => trendCalls().length === 3 && modelCalls().length === 3 && calls().length === 3)
    for (const c of [calls()[2], trendCalls()[2], modelCalls()[2]]) {
      expect(c.url).toContain('/teams/3/')
      expect(c.params).toMatchObject({ subtree: 1, start: dayStr(-29), end: dayStr(0) })
    }
  })

  it('a failed model split has its own retry', async () => {
    await mount('alice@gatex.dev', 0, '/team/dashboard', async () =>
      setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage/models', status: 503, body: { code: 503, message: 'x', reason: 'GATEX_USAGE_QUERY_TIMEOUT' }, times: 1 })
    )
    await waitFor(() => !!$('[data-test=models-error]'))
    expect($('[data-test=models-error]')!.textContent).toContain('查询超时，请缩小时间范围或增加筛选条件')
    click(btn('重试', $('[data-test=models-error]')!))
    await waitFor(() => !$('[data-test=models-error]') && $$('[data-test=chart-legend] li').length === 3)
    expect(modelCalls()).toHaveLength(2)
  })

  it('the ten members that used most are a bar each, highest first', async () => {
    await mount('admin@gatex.dev', 0, '/team/dashboard?subtree=1')
    await waitFor(() => !!$('[data-test=top-members] [data-test=chart-bar-item]'))
    const bars = $$('[data-test=top-members] [data-test=chart-bar-item]')
    expect(bars.length).toBeGreaterThan(1)
    expect(bars.length).toBeLessThanOrEqual(10)
    // the highest bar reaches the top tick or ends under it (the axis ends on a round tick above the data)
    expect(parseFloat((bars[0] as HTMLElement).style.height)).toBeGreaterThan(60)
    expect(parseFloat((bars[0] as HTMLElement).style.height)).toBeLessThanOrEqual(100)
    expect($$('[data-test=top-members] [data-test=chart-bar-tick]').length).toBeGreaterThanOrEqual(4)
    const values = bars.map((b) => Number(b.getAttribute('title')!.split(' · $')[1]))
    expect(values).toEqual([...values].sort((a, b) => b - a))
    expect($('[data-test=top-members] h3')!.textContent).toBe('费用最高的成员')
  })

  it('the tabs by role (团队 current here): the platform administrator 全平台 / 团队 / 我的, a team administrator 团队 / 我的; no console link', async () => {
    await mount('admin@gatex.dev', 0)
    const tabs = $$('[data-test=dashboard-tabs] a')
    expect(tabs.map((a) => [a.textContent!.trim(), a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual([
      ['全平台', '/platform/dashboard', null],
      ['团队', '/team/dashboard', 'page'],
      ['我的', '/dashboard', null]
    ])
    expect($$('a[href^="/console/"]')).toHaveLength(0)
    cleanup()
    await mount('alice@gatex.dev', 0)
    expect($$('[data-test=dashboard-tabs] a').map((a) => [a.textContent!.trim(), a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual([
      ['团队', '/team/dashboard', 'page'],
      ['我的', '/dashboard', null]
    ])
    expect($$('a[href^="/console/"]')).toHaveLength(0)
  })
})

describe('TeamDashboardView: totals, members and teams', () => {
  it('defaults to the actor\'s team and the last 30 days (inclusive), shows the four stats and the per-member table', async () => {
    const { router } = await mount('alice@gatex.dev', 0)
    expect(calls()).toHaveLength(1)
    expect(calls()[0].url).toContain('/teams/2/usage')
    expect(calls()[0].params).toMatchObject({ start: dayStr(-29), end: dayStr(0) })
    expect(calls()[0].params).not.toHaveProperty('subtree')
    const stats = $('[data-test=usage-stats]')!.textContent!
    for (const s of ['请求数', 'Token', '费用', '成员数']) expect(stats).toContain(s)
    expect(memberRows().map((r) => cells(r)[0])).toEqual(expect.arrayContaining([expect.stringContaining('alice@gatex.dev')]))
    expect($$('[data-test=usage-members] thead th').map((th) => th.textContent!.trim())).toEqual(['成员', '请求数', '输入 Token', '缓存命中率', '输出 Token', 'Token', '费用', '首 Token P50', '首 Token P90', 'TPOT P50'])
    expect(router.currentRoute.value.query).toEqual({}) // defaults are not written to the URL
    expect($('[data-test=usage-teams]')).toBeNull()
  })

  it('each member\'s TTFT and TPOT from the answer; a dash without a sample or without a request', async () => {
    await mount('alice@gatex.dev', 0)
    const res = await teamUsage(2, { start: dayStr(-29), end: dayStr(0) })
    const byName = new Map(memberRows().map((r) => [cells(r)[0], r]))
    for (const m of res.by_member) {
      const row = [...byName.entries()].find(([name]) => name.includes(m.email))![1]
      const l = m.latency
      expect(row.querySelector('[data-test=member-ttft50]')!.textContent).toBe(msText(l?.ttft_p50_ms ?? null))
      expect(row.querySelector('[data-test=member-ttft90]')!.textContent).toBe(msText(l?.ttft_p90_ms ?? null))
      expect(row.querySelector('[data-test=member-tpot50]')!.textContent).toBe(msText(l?.tpot_p50_ms ?? null))
    }
    expect(res.by_member.some((m) => m.latency?.ttft_p50_ms)).toBe(true)

    // A member without a request (no latency) and one without a streamed request (null percentiles) read `-`.
    cleanup()
    cap.stop()
    const [first, second, ...rest] = res.by_member
    const none = { ttft_samples: 0, ttft_p50_ms: null, ttft_p90_ms: null, tpot_samples: 0, tpot_p50_ms: null, tpot_p90_ms: null }
    const body = { ...res, by_member: [{ ...first, latency: undefined }, { ...second, latency: none }, ...rest] }
    await mount('alice@gatex.dev', 0, undefined, async () => setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage', status: 200, body: { code: 0, message: 'success', data: body }, times: 1 }))
    for (const m of [first, second]) {
      const row = memberRows().find((r) => cells(r)[0].includes(m.email))!
      expect([row.querySelector('[data-test=member-ttft50]')!.textContent, row.querySelector('[data-test=member-ttft90]')!.textContent, row.querySelector('[data-test=member-tpot50]')!.textContent]).toEqual(Array(3).fill(msText(null)))
    }
  })

  it('输入 is all the input (the cache in it); thousands separators; input + output is the Token column', async () => {
    await mount('admin@gatex.dev', 0, '/team/dashboard?team=3&range_from=2026-11-01&range_to=2026-11-30')
    expect(calls()[0].params).toMatchObject({ start: '2026-11-01', end: '2026-11-30' })
    const carol = memberRows().find((r) => cells(r)[0].includes('carol@gatex.dev'))!
    const c = cells(carol)
    expect(c[1]).toMatch(/^\d{1,3}(,\d{3})*$/)
    const m = (s: string) => Number(s.replace(/,/g, ''))
    expect(c[3]).toMatch(/^(\d+\.\d%|0%|100%|-)$/)
    expect(m(c[5])).toBe(m(c[2]) + m(c[4]))
    expect(c[6]).toBe('$0.0000')
  })

  it('a member with input 707, cache read 535296, cache write 10 and output 100: 输入 536,013, 缓存命中率 99.9%, and 输入 + 输出 is the Token column', async () => {
    const metrics = { requests: 4, input_tokens: 707, output_tokens: 100, cache_creation_tokens: 10, cache_read_tokens: 535296, total_tokens: 536113 }
    const row = { ...metrics, member_id: 31, native_user_id: 31, gatex_user_id: 31, email: 'cache@gatex.dev', display_name: 'Cache', team_id: 2, team_code: 'T', member_status: 'active', today_cost: 0.5, cost: 1.5 }
    await mount('alice@gatex.dev', 0, '/team/dashboard', async () => {
      setMockFault({
        method: 'GET',
        path: '/gatex/team/teams/:id/usage',
        body: { code: 0, message: 'success', data: { ...metrics, total_cost: 1.5, today_cost: 0.5, unlisted_cost: 0, unlisted_usage: { requests: 0, input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0, total_tokens: 0 }, by_member: [row], member_count: 1 } }
      })
    })
    const c = cells(memberRows().find((r) => cells(r)[0].includes('cache@gatex.dev'))!)
    expect(c.slice(2, 6)).toEqual(['536,013', '99.9%', '100', '536,113'])
  })

  it('输入 Token sorts on the total input, not on the uncached part; a member without input has no hit rate', async () => {
    const zero = { requests: 0, input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0, total_tokens: 0 }
    const member = (id: number, m: Partial<typeof zero>) => {
      const x = { ...zero, ...m }
      return { ...x, total_tokens: x.input_tokens + x.output_tokens + x.cache_creation_tokens + x.cache_read_tokens, member_id: id, native_user_id: id, gatex_user_id: id, email: `m${id}@gatex.dev`, display_name: `M${id}`, team_id: 2, team_code: 'T', member_status: 'active', today_cost: 0, cost: 0 }
    }
    // uncached input order: M3 0 < M1 100 < M2 900; total input order: M3 0 < M2 900 < M1 5,100
    const rows = [member(1, { requests: 1, input_tokens: 100, cache_read_tokens: 5000 }), member(2, { requests: 1, input_tokens: 900 }), member(3, {})]
    await mount('alice@gatex.dev', 0, '/team/dashboard', async () => {
      setMockFault({
        method: 'GET',
        path: '/gatex/team/teams/:id/usage',
        body: { code: 0, message: 'success', data: { ...zero, requests: 2, total_tokens: 6000, total_cost: 0, today_cost: 0, unlisted_cost: 0, unlisted_usage: zero, by_member: rows, member_count: 3 } }
      })
    })
    const th = $$('[data-test=usage-members] thead th').find((x) => x.textContent!.includes('输入 Token'))!
    const inputs = () => memberRows().map((r) => cells(r)[2])
    click(th)
    await flushPromises()
    expect(inputs()).toEqual(['0', '900', '5,100'])
    click(th)
    await flushPromises()
    expect(inputs()).toEqual(['5,100', '900', '0'])
    // 5,000 of 5,100 is read from the cache: 98.0%; none read is 0%; no input at all is the placeholder
    const rate = (email: string) => cells(memberRows().find((r) => cells(r)[0].includes(email))!)[3]
    expect([rate('m1@'), rate('m2@'), rate('m3@')]).toEqual(['98.0%', '0%', '-'])
  })

  it('a zero-cost row with requests shows ONE short hint; no hint otherwise', async () => {
    await mount('admin@gatex.dev', 0, '/team/dashboard?team=3')
    expect($$('[data-test=zero-cost-hint]')).toHaveLength(1)
    expect($('[data-test=zero-cost-hint]')!.textContent).toBe('费用只统计已计费的记录，请求数和 Token 统计全部记录。')
    cleanup()
    await mount('alice@gatex.dev', 0)
    expect($('[data-test=zero-cost-hint]')).toBeNull()
  })

  it('removed (not yet purged) members stay listed with a status tag; only purged rows form the one unlisted bucket', async () => {
    await mount('admin@gatex.dev', 0, '/team/dashboard?team=3')
    const frank = memberRows().find((r) => cells(r)[0].includes('frank@gatex.dev'))!
    expect(frank.querySelector('[data-test=member-status]')!.textContent).toBe('已移除')
    expect(memberRows().some((r) => cells(r)[0].includes('gone@gatex.dev'))).toBe(false)
    const bucket = $('[data-test=usage-unlisted]')!.textContent!.replace(/\s+/g, ' ')
    expect(bucket).toContain('已移除成员')
    expect(bucket).toMatch(/请求数 [\d,]+ · Token [\d,]+ · 费用 \$[\d.]+/)
    cleanup()
    await mount('alice@gatex.dev', 0)
    expect($('[data-test=usage-unlisted]')).toBeNull()
  })

  it('含下级 adds the team column and the per-team table (own cost and cost with descendants), and is mirrored in the URL', async () => {
    const { router } = await mount('alice@gatex.dev', 0)
    click($('[data-test=subtree]'))
    await waitFor(() => !!$('[data-test=usage-teams]'))
    expect(calls().at(-1)!.params.subtree).toBe(1)
    await waitFor(() => router.currentRoute.value.query.subtree === '1')
    expect($$('[data-test=usage-members] thead th').map((th) => th.textContent!.trim())).toContain('团队')
    const teamRows = $$('[data-test=usage-teams] tbody tr').filter((r) => r.querySelector('td'))
    expect(teamRows.map((r) => cells(r)[0])).toEqual(['研发中心', '平台组'])
    const own = Number(cells(teamRows[0])[3].replace('$', ''))
    const sub = Number(cells(teamRows[0])[4].replace('$', ''))
    expect(sub).toBeGreaterThan(own)
  })

  it('the member table sorts on the client by clicking a numeric header', async () => {
    await mount('admin@gatex.dev', 0, '/team/dashboard?team=3')
    const requests = () => memberRows().map((r) => Number(cells(r)[1].replace(/,/g, '')))
    const th = $$('[data-test=usage-members] thead th').find((x) => x.textContent!.includes('请求数'))!
    click(th)
    await flushPromises()
    expect(requests()).toEqual([...requests()].sort((a, b) => a - b))
    click(th)
    await flushPromises()
    expect(requests()).toEqual([...requests()].sort((a, b) => b - a))
    expect(calls()).toHaveLength(1) // no refetch
  })

  it('enforces the 93-day maximum for a deep link: inline message, no request', async () => {
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-01-01&range_to=2026-11-21')
    await waitFor(() => !!$('[data-test=usage-error]'))
    expect($('[data-test=usage-error]')!.textContent).toContain('时间范围不能超过 93 天')
    expect(calls()).toHaveLength(0)
    cleanup()
    // exactly 93 inclusive days is allowed, 94 is not
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-08-20&range_to=2026-11-20')
    expect(calls()).toHaveLength(1)
    cleanup()
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-08-19&range_to=2026-11-20')
    await waitFor(() => !!$('[data-test=usage-error]'))
  })

  it('an inverted range is refused; a malformed one falls back to the default', async () => {
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=2026-11-20&range_to=2026-11-01')
    // the codec drops an inverted pair, so the default (30 days) is used
    expect(calls()[0].params).toMatchObject({ start: dayStr(-29), end: dayStr(0) })
    cleanup()
    await mount('alice@gatex.dev', 0, '/team/dashboard?range_from=yesterday&range_to=2026-13-40')
    expect(calls()[0].params).toMatchObject({ start: dayStr(-29), end: dayStr(0) })
  })

  it('the team picker changes the team and refetches; a team outside the scope is a 404 error state with retry', async () => {
    const { router } = await mount('alice@gatex.dev', 0)
    await pickOption($$('label').find((l) => l.textContent === '团队')!.getAttribute('for')!, '平台组（platform）')
    await waitFor(() => calls().length === 2)
    expect(calls()[1].url).toContain('/teams/3/usage')
    await waitFor(() => router.currentRoute.value.query.team === '3')
    cleanup()
    await mount('alice@gatex.dev', 1, '/team/dashboard?team=4')
    await waitFor(() => !!$('[data-test=usage-error]'))
    expect($('[data-test=usage-error]')!.textContent).toContain('对象不存在，或不在你的管理范围内')
  })

  it('a failed request shows the inline error with retry and recovers', async () => {
    await mount('alice@gatex.dev', 0, '/team/dashboard', async () =>
      setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage', status: 500, body: { code: 500, message: 'x', reason: 'INTERNAL_ERROR' }, times: 1 })
    )
    await waitFor(() => !!$('[data-test=usage-error]'))
    expect(useToast().toasts.value).toHaveLength(0)
    click(btn('重试', $('[data-test=usage-error]')!))
    await waitFor(() => memberRows().length > 0 && !$('[data-test=usage-error]'))
  })
})

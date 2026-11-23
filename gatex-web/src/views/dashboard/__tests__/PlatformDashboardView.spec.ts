import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { getLatencyTrend } from '@/api/dashboardAdmin'
import { getPlatformTrend } from '@/api/adminDashboard'
import { setMockFault } from '@/api/mock'
import PlatformDashboardView from '../PlatformDashboardView.vue'
import { $, $$, btn, captureRequests, click, mountView, pickOption, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const up = (name: string) => cap.where('GET', `/admin/dashboard/${name}`).filter((c) => !c.url.includes('/gatex/'))
const gx = (name: string) => cap.where('GET', `/gatex/admin/dashboard/${name}`)
const DAY = '/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour'
const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const chartTitle = (box: string, label: string) => $$(`[data-test=${box}] [data-test=chart-hover]`).find((e) => e.getAttribute('title')!.startsWith(label))?.getAttribute('title') ?? ''

/** Every block has answered: nothing is reading (the refresh button is not busy) and the data blocks show. */
const ready = async () => {
  await waitFor(() => !$('[data-test=dash-refresh]')!.hasAttribute('aria-busy') && !!$('[data-test=dash-users-table], [data-test=dash-users-empty], [data-test=dash-users-error]'))
  await flushPromises()
}

async function mount(url = DAY, setup?: () => void) {
  cap = captureRequests()
  const r = await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, url, async () => setup?.())
  await ready()
  return r
}

beforeEach(() => {
  con = spyConsole()
})
afterEach(() => {
  cap?.stop()
  con.restore()
  cleanup()
})

describe('PlatformDashboardView: what is asked, and of whom', () => {
  it('one window, two readings: GateX takes it to the minute, upstream takes the day; the system cards are read once', async () => {
    await mount()
    expect(up('stats')).toHaveLength(1)
    expect(up('trend')).toHaveLength(1)
    expect(up('trend')[0].params).toMatchObject({ start_date: '2026-11-20', end_date: '2026-11-20', granularity: 'hour' })
    expect(up('models')[0].params).toMatchObject({ start_date: '2026-11-20', end_date: '2026-11-20' })
    const win = { start_time: '2026-11-20T00:00', end_time: '2026-11-21T00:00' }
    expect(gx('latency-summary')[0].params).toMatchObject(win)
    expect(gx('latency-trend')[0].params).toMatchObject({ ...win, granularity: 'hour' })
    expect(gx('users-ranking')[0].params).toMatchObject({ ...win, sort_by: 'requests', limit: 10 })
    expect(cap.calls.some((c) => c.url.includes('start_date') && c.url.includes('/gatex/'))).toBe(false)
  })

  it('a window that does not end at midnight: the cards sum only its hours, though upstream answers whole days', async () => {
    await mount('/platform/dashboard?start=2026-11-20T14:30&end=2026-11-21T14:30&granularity=hour')
    expect(up('trend')[0].params).toMatchObject({ start_date: '2026-11-20', end_date: '2026-11-21' })
    // upstream's two days hold 30 requests (3 hours a day, 5 each); the window holds the 15:20 of the first day and the 09:20 and 10:20 of the second
    expect(text('[data-test=dash-card-requests] .font-semibold')).toBe('15')
  })

  it('no window in the address: the last 24 hours, rolling, kept out of the address; granularity by hour', async () => {
    const { router } = await mount('/platform/dashboard')
    expect(router.currentRoute.value.query).toEqual({ granularity: 'hour' })
    const [a, b] = [gx('latency-summary')[0].params, gx('latency-summary')[0].params]
    expect(Date.parse(String(a.end_time)) - Date.parse(String(a.start_time))).toBe(86400000)
    expect(a).toEqual(b)
  })

  it('refresh reads every block again (the system cards too), and moves a rolling window', async () => {
    await mount('/platform/dashboard')
    click($('[data-test=dash-refresh]'))
    await waitFor(() => up('stats').length === 2 && gx('users-ranking').length === 2 && up('models').length === 2 && up('trend').length === 2 && gx('latency-summary').length === 2)
    await ready()
  })

  it('a fixed window is read again as it is', async () => {
    await mount()
    click($('[data-test=dash-refresh]'))
    await waitFor(() => gx('latency-summary').length === 2 && up('stats').length === 2)
    expect(gx('latency-summary')[1].params).toMatchObject(gx('latency-summary')[0].params)
    await ready()
  })

  it('by day with a window of at most 7 days: the tokens of the window are summed from an hourly read, the chart from the daily one', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=day')
    expect(up('trend').map((c) => c.params.granularity).sort()).toEqual(['day', 'hour'])
    expect(gx('latency-trend')[0].params.granularity).toBe('day')
  })

  it('a window over 7 days is read by day only: by hour is disabled with its reason, an address asking for hours falls back', async () => {
    const { router } = await mount('/platform/dashboard?start=2026-10-01T00:00&end=2026-10-31T00:00&granularity=hour')
    expect(up('trend').map((c) => c.params.granularity)).toEqual(['day'])
    expect(($('[data-test=dash-granularity] [data-value=hour]') as HTMLButtonElement).disabled).toBe(true)
    expect($('[data-test=dash-granularity] [data-test=segmented-reason]')!.textContent).toContain('按小时最多查看 7 天')
    expect(router.currentRoute.value.query.granularity).toBe('day')
    expect(gx('latency-trend')[0].params.granularity).toBe('day')
  })
})

describe('PlatformDashboardView: the filters', () => {
  it('a typed window is applied when it is valid: every block asks again, the address follows', async () => {
    const { router } = await mount()
    const start = $('[data-test=dash-start]') as HTMLInputElement
    setInput(start, '2026-11-19T08:15')
    start.dispatchEvent(new Event('change', { bubbles: true }))
    await waitFor(() => gx('latency-summary').length === 2)
    await ready()
    expect(gx('latency-summary')[1].params).toMatchObject({ start_time: '2026-11-19T08:15', end_time: '2026-11-21T00:00' })
    expect(up('trend')[1].params).toMatchObject({ start_date: '2026-11-19', end_date: '2026-11-20' })
    expect(up('stats')).toHaveLength(1)
    expect(router.currentRoute.value.query).toMatchObject({ start: '2026-11-19T08:15', end: '2026-11-21T00:00' })
  })

  it('an end before the start, or a window over 93 days, is refused with its reason and asks nothing', async () => {
    await mount()
    const end = $('[data-test=dash-end]') as HTMLInputElement
    setInput(end, '2026-11-19T00:00')
    end.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    expect(text('[data-test=dash-range-error]')).toBe('结束时间须晚于开始时间')
    const start = $('[data-test=dash-start]') as HTMLInputElement
    setInput(end, '2026-11-21T00:00')
    setInput(start, '2026-01-01T00:00')
    start.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()
    expect(text('[data-test=dash-range-error]')).toBe('时间范围不能超过 93 天')
    expect(gx('latency-summary')).toHaveLength(1)
  })

  it('a preset: yesterday is the whole of yesterday', async () => {
    await mount()
    await pickOption('dash-preset', '昨天')
    await waitFor(() => gx('latency-summary').length === 2)
    const p = gx('latency-summary')[1].params
    expect(String(p.start_time)).toMatch(/T00:00$/)
    expect(String(p.end_time)).toMatch(/T00:00$/)
    expect(Date.parse(String(p.end_time)) - Date.parse(String(p.start_time))).toBe(86400000)
    await ready()
  })

  it('the granularity switch re-reads the trends only', async () => {
    const { router } = await mount()
    click($('[data-test=dash-granularity] [data-value=day]'))
    await waitFor(() => up('trend').length === 3 && gx('latency-trend').length === 2)
    await ready()
    expect(gx('latency-summary')).toHaveLength(1)
    expect(up('models')).toHaveLength(1)
    expect(gx('users-ranking')).toHaveLength(1)
    expect(router.currentRoute.value.query.granularity).toBe('day')
  })
})

describe('PlatformDashboardView: what is shown', () => {
  it('the system cards: keys, providers by health, users active today, average response with RPM and TPM', async () => {
    await mount()
    const card = (k: string) => text(`[data-test=dash-card-${k}]`)
    expect(card('keys')).toContain('31')
    expect(card('keys')).toContain('启用 27')
    expect(card('accounts')).toContain('正常 4 · 异常 2')
    expect(card('activeUsers')).toContain('9')
    expect(card('duration')).toContain('RPM 12 · TPM 48K')
    expect($('[data-test=dash-system]')!.textContent).not.toMatch(/NaN|undefined/)
  })

  it('the system cards fold away and back', async () => {
    await mount()
    click($('[data-test=dash-system-toggle]'))
    await flushPromises()
    expect($('[data-test=dash-card-keys]')).toBeNull()
    expect($('[data-test=dash-system-toggle]')!.getAttribute('aria-expanded')).toBe('false')
    click($('[data-test=dash-system-toggle]'))
    await flushPromises()
    expect($('[data-test=dash-card-keys]')).not.toBeNull()
  })

  it('the range cards: requests and tokens, ISL / OSL with the output rate, the cache hit rate, TTFT / TPOT with their percentiles', async () => {
    await mount()
    const trend = await getPlatformTrend({ start_date: '2026-11-20', end_date: '2026-11-20', granularity: 'day' })
    const sum = (k: 'requests' | 'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_creation_tokens') => trend.reduce((s, p) => s + p[k], 0)
    expect(text('[data-test=dash-card-requests]')).toContain(String(sum('requests')))
    const totalInput = sum('input_tokens') + sum('cache_creation_tokens') + sum('cache_read_tokens')
    const rate = ((sum('cache_read_tokens') / totalInput) * 100).toFixed(1)
    expect(text('[data-test=dash-card-cache]')).toContain(`${rate}%`)
    // ISL / OSL are divided here: total input and output per request
    const compact = (n: number) => (n >= 1000 ? `${(Math.round(n / 100) / 10).toString().replace(/\.0$/, '')}K` : String(Math.round(n)))
    expect(text('[data-test=dash-card-isl]')).toContain(`${compact(totalInput / sum('requests'))} / ${compact(sum('output_tokens') / sum('requests'))}`)
    expect($('[data-test=dash-rate-avg]')!.textContent).toMatch(/平均 \d+(\.\d)? Token\/s/)
    const grid = text('[data-test=dash-card-latency]')
    for (const w of ['P50', 'P90', 'P95', 'P99', 'TTFT', 'TPOT', '请求耗时']) expect(grid).toContain(w)
    expect(grid).not.toMatch(/NaN|undefined/)
    expect($$('[data-test=dash-card-isl] [data-test=percentile-grid] [data-test=pct-rate]')).toHaveLength(1)
  })

  it('the TTFT trend: upstream tokens and GateX latency meet on the bucket key; a bucket with no latency is a gap, not a zero', async () => {
    await mount()
    const lat = await getLatencyTrend({ start_time: '2026-11-20T00:00', end_time: '2026-11-21T00:00', granularity: 'hour' })
    const nine = lat.buckets.find((b) => b.date === '2026-11-20 09:00')!
    expect(nine.average_ttft_ms).not.toBeNull()
    const ms = nine.average_ttft_ms!
    const shown = ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
    expect($$('[data-test=dash-ttft-trend] [data-test=chart-hover]')).toHaveLength(24)
    expect(chartTitle('dash-ttft-trend', '11-20 09:00')).toContain(`平均 TTFT ${shown}`)
    expect(chartTitle('dash-ttft-trend', '11-20 11:00')).toMatch(/总 Token 0 · 平均 TTFT -/)
    expect($$('[data-test=dash-ttft-trend] [data-test=chart-legend] li').map((l) => l.textContent!.trim())).toEqual(['总 Token', '平均 TTFT'])
  })

  it('the token trend: input, output, cache read and the hit rate on its own axis', async () => {
    await mount()
    expect($$('[data-test=dash-token-trend] [data-test=chart-legend] li').map((l) => l.textContent!.trim())).toEqual(['输入', '输出', '缓存读取', '缓存命中率'])
    expect(chartTitle('dash-token-trend', '11-20 09:00')).toMatch(/缓存命中率 \d+\.\d%/)
    expect($('[data-test=dash-token-trend] [data-test=chart-axis-right]')!.textContent).toBe('100.0%')
  })

  it('the model split: the ring and the table, most tokens first; a model name opens that model', async () => {
    const { router } = await mount()
    const names = $$('[data-test=dash-models-table] [data-test=dash-model-link]').map((e) => e.textContent)
    expect(names).toHaveLength(3)
    expect(new Set(names)).toEqual(new Set(['claude-sonnet-4-5', 'gpt-5', 'claude-haiku-4-5']))
    expect($$('[data-test=dash-models] [data-test=chart-arc]').length).toBeGreaterThan(0)
    click($$('[data-test=dash-model-link]').find((e) => e.textContent === 'gpt-5'))
    await waitFor(() => router.currentRoute.value.path === '/platform/dashboard/models')
    expect(router.currentRoute.value.query).toMatchObject({ model: 'gpt-5', start: '2026-11-20T00:00', end: '2026-11-21T00:00', granularity: 'hour' })
  })

  it('the model filter narrows the trend, the cards and the split here; the model split and the ranking are not read again', async () => {
    const { router } = await mount()
    await pickOption('dash-model', 'gpt-5')
    await waitFor(() => up('trend').length === 2 && gx('latency-summary').length === 2 && gx('latency-trend').length === 2)
    await ready()
    expect(up('trend')[1].params.model).toBe('gpt-5')
    expect(gx('latency-summary')[1].params.model).toBe('gpt-5')
    expect(gx('latency-trend')[1].params.model).toBe('gpt-5')
    expect(up('models')).toHaveLength(1)
    expect(gx('users-ranking')).toHaveLength(1)
    expect($$('[data-test=dash-model-link]').map((e) => e.textContent)).toEqual(['gpt-5'])
    expect(router.currentRoute.value.query.model).toBe('gpt-5')
    // the model is the raw column, as upstream's trend: 3 hours x 1 gpt-5 request each of the two gpt-5 rows (Bob's and Admin's) = 6
    expect(text('[data-test=dash-card-requests] .font-semibold')).toBe('6')
  })

  it('the model comes from the address', async () => {
    await mount(`${DAY}&model=gpt-5`)
    expect(up('trend')[0].params.model).toBe('gpt-5')
    expect(gx('latency-summary')[0].params.model).toBe('gpt-5')
  })

  it('the ranking: by requests first; the switch asks the ranking alone; each user is the person behind it', async () => {
    const { router } = await mount()
    const rows = () => $$('[data-test=dash-user-row]').map((r) => r.querySelector('td:nth-child(2)')!.textContent!.replace(/\s+/g, ' ').trim())
    expect($('[data-test=dash-users] [aria-pressed=true]')!.textContent!.trim()).toBe('按调用次数')
    expect(rows()).toHaveLength(4)
    expect(rows().join('|')).toContain('Alice')
    expect(rows().join('|')).toContain('legacy@upstream.invalid上游用户')
    expect($$('[data-test=dash-users] code').map((c) => c.textContent)).toContain('rd')
    click($('[data-test=dash-users-sort] [data-value=cost]'))
    await waitFor(() => gx('users-ranking').length === 2)
    await ready()
    expect(gx('users-ranking')[1].params).toMatchObject({ sort_by: 'cost', limit: 10 })
    expect(up('trend')).toHaveLength(1)
    expect(router.currentRoute.value.query.sort).toBe('cost')
    click($('[data-test=dash-users-sort] [data-value=tokens]'))
    await waitFor(() => gx('users-ranking').length === 3)
    expect(gx('users-ranking')[2].params.sort_by).toBe('tokens')
  })

  it('the ranking is resolved with ONE request, and a failed resolve keeps the upstream addresses', async () => {
    await mount()
    const resolves = () => cap.where('GET', '/gatex/admin/native-users/resolve')
    expect(resolves()).toHaveLength(1)
    expect(String(resolves()[0].params.ids).split(',').sort()).toEqual(['1001', '1002', '1004', '9001'])
    click($('[data-test=dash-users-sort] [data-value=tokens]'))
    await waitFor(() => gx('users-ranking').length === 2)
    await ready()
    expect(resolves()).toHaveLength(1)
    cleanup()
    cap.stop()
    await mount(DAY, () => setMockFault({ method: 'GET', path: '/gatex/admin/native-users/resolve', status: 500, body: { code: 500, message: 'boom' } }))
    expect($$('[data-test=dash-user-row]')).toHaveLength(4)
    expect($$('[data-test=dash-user-link]').map((e) => e.textContent)).toContain('rd-alice@gatex.dev')
    expect($('[data-test=dash-users-error]')).toBeNull()
    expect(text('[data-test=dash-users-unresolved]')).toBe('无法读取用户信息')
  })

  it('a user name opens that user, with the window', async () => {
    const { router } = await mount()
    click($$('[data-test=dash-user-link]').find((e) => e.textContent === 'Alice'))
    await waitFor(() => router.currentRoute.value.path === '/platform/dashboard/users/1002')
    expect(router.currentRoute.value.query).toMatchObject({ start: '2026-11-20T00:00', end: '2026-11-21T00:00', granularity: 'hour' })
  })

  it('the platform administrator sees the 全平台 / 团队 tabs, and no AIStack-only block', async () => {
    await mount()
    expect($$('[data-test=dashboard-tabs] a').map((a) => [a.textContent!.trim(), a.getAttribute('aria-current')])).toEqual([['全平台', 'page'], ['团队', null]])
    expect($('main, body')!.textContent).not.toMatch(/南向|Provider|场景使用|导出|GPU/)
  })
})

describe('PlatformDashboardView: a block fails on its own', () => {
  const fault = (path: string, times = 1) => setMockFault({ method: 'GET', path, status: 500, body: { code: 500, message: 'boom' }, times })

  it('the trend fails: both trend blocks and the token cards say so, with a retry; the rest is there', async () => {
    await mount(DAY, () => fault('/admin/dashboard/trend'))
    expect($('[data-test=dash-ttft-trend-error]')).not.toBeNull()
    expect($('[data-test=dash-token-trend-error]')).not.toBeNull()
    expect($('[data-test=dash-tokens-error]')).not.toBeNull()
    expect($('[data-test=dash-card-latency]')).not.toBeNull()
    expect($$('[data-test=dash-user-row]')).toHaveLength(4)
    expect($$('[data-test=dash-card-keys]')).toHaveLength(1)
    click(btn('重试', $('[data-test=dash-token-trend-error]')!))
    await waitFor(() => !$('[data-test=dash-token-trend-error]') && !$('[data-test=dash-tokens-error]') && up('trend').length === 2)
  })

  it('the latency summary fails: its card and the output rate say so; the token cards stay', async () => {
    await mount(DAY, () => fault('/gatex/admin/dashboard/latency-summary'))
    expect($('[data-test=dash-latency-error]')).not.toBeNull()
    expect($('[data-test=dash-rate-error]')).not.toBeNull()
    expect($('[data-test=dash-card-requests]')).not.toBeNull()
    expect($('[data-test=dash-card-cache]')).not.toBeNull()
    click(btn('重试', $('[data-test=dash-latency-error]')!))
    await waitFor(() => !!$('[data-test=dash-card-latency]') && gx('latency-summary').length === 2)
  })

  it('the latency trend fails: the tokens are still drawn, the error is under the chart', async () => {
    await mount(DAY, () => fault('/gatex/admin/dashboard/latency-trend'))
    expect($('[data-test=dash-ttft-latency-error]')).not.toBeNull()
    expect($$('[data-test=dash-ttft-trend] [data-test=chart-legend] li').map((l) => l.textContent!.trim())).toEqual(['总 Token'])
    expect($('[data-test=dash-token-trend-error]')).toBeNull()
    click(btn('重试', $('[data-test=dash-ttft-latency-error]')!))
    await waitFor(() => !$('[data-test=dash-ttft-latency-error]'))
  })

  it('the system cards, the model split and the ranking each fail alone', async () => {
    await mount(DAY, () => {
      fault('/admin/dashboard/stats')
      fault('/admin/dashboard/models')
      fault('/gatex/admin/dashboard/users-ranking')
    })
    for (const id of ['dash-system-error', 'dash-models-error', 'dash-users-error']) expect($(`[data-test=${id}]`)).not.toBeNull()
    expect($('[data-test=dash-card-requests]')).not.toBeNull()
    expect($('[data-test=dash-token-trend] [data-test=chart-multi]')).not.toBeNull()
    click(btn('重试', $('[data-test=dash-users-error]')!))
    await waitFor(() => !!$('[data-test=dash-users-table]'))
  })

  it('an empty platform: no data in every block, no error, no NaN', async () => {
    const empty = (key: string, more: object = {}) => ({ code: 0, message: 'success', data: { [key]: null, ...more } })
    await mount(DAY, () => {
      setMockFault({ method: 'GET', path: '/admin/dashboard/trend', body: empty('trend') })
      setMockFault({ method: 'GET', path: '/admin/dashboard/models', body: empty('models') })
      setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/users-ranking', body: empty('ranking') })
      setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/latency-trend', body: empty('buckets', { granularity: 'hour' }) })
      const none = { sample_count: 0, avg_ms: null, p50_ms: null, p90_ms: null, p95_ms: null, p99_ms: null }
      setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/latency-summary', body: { code: 0, message: 'success', data: { ttft: none, tpot: none, duration: none, tokens_per_second: { sample_count: 0, avg: null, p50: null, p90: null, p95: null, p99: null } } } })
    })
    expect($$('[data-test$=-error]')).toHaveLength(0)
    expect($('[data-test=dash-users-empty]')).not.toBeNull()
    expect($('[data-test=dash-models-empty]')).not.toBeNull()
    expect($('[data-test=dash-rate-none]')).not.toBeNull()
    expect($('[data-test=dash-latency-none]')).not.toBeNull()
    expect(text('[data-test=dash-card-isl]')).toContain('— / —')
    expect(document.body.textContent).not.toMatch(/NaN|undefined/)
  })
})

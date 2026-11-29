import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { getLatencySummary, getLatencyTrend, getModelStats, getUsersRanking } from '@/api/dashboardAdmin'
import { setMockFault } from '@/api/mock'
import { rateOfTpot, rateText, tpotText } from '../dashboardMetrics'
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
const compact = (n: number) => (n >= 1000 ? `${(Math.round(n / 100) / 10).toString().replace(/\.0$/, '')}K` : String(Math.round(n)))
const WIN = { start_time: '2026-11-20T00:00', end_time: '2026-11-21T00:00' }

/** Every block has answered: nothing is reading (the refresh button is not busy) and the data blocks show. */
const ready = async () => {
  await waitFor(() => !!$('[data-test=dash-refresh]') && !$('[data-test=dash-refresh]')!.hasAttribute('aria-busy') && !!$('[data-test=dash-users-table], [data-test=dash-users-empty], [data-test=dash-users-error]'))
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
    expect(gx('models')).toHaveLength(1)
    expect(gx('models')[0].params).toMatchObject(WIN)
    expect(gx('latency-summary')[0].params).toMatchObject(WIN)
    expect(gx('latency-trend')[0].params).toMatchObject({ ...WIN, granularity: 'hour' })
    expect(gx('users-ranking')[0].params).toMatchObject({ ...WIN, sort_by: 'requests', limit: 10 })
    expect(up('models')).toHaveLength(0)
    expect(cap.calls.some((c) => c.url.includes('start_date') && c.url.includes('/gatex/'))).toBe(false)
  })

  it('the figures of the window are the model split summed: the card total is the models\' total Token (to the minute)', async () => {
    await mount('/platform/dashboard?start=2026-11-20T15:30&end=2026-11-21T15:30&granularity=hour')
    const rows = await getModelStats({ start_time: '2026-11-20T15:30', end_time: '2026-11-21T15:30' })
    const total = rows.reduce((s, m) => s + m.total_tokens, 0)
    const requests = rows.reduce((s, m) => s + m.requests, 0)
    // from 15:30 the 15:20 requests of the first day are out: 3 slots of the second day, 5 requests each
    expect(requests).toBe(15)
    expect(text('[data-test=dash-requests]')).toBe('15')
    expect(text('[data-test=dash-total]')).toBe(compact(total))
    // and no trend is summed: upstream answers whole days
    expect(up('trend')[0].params).toMatchObject({ start_date: '2026-11-20', end_date: '2026-11-21' })
  })

  it('the Token / requests card: the total Token first, the request count beside it at the same size, the parts below, no 合计 row', async () => {
    await mount()
    const rows = await getModelStats(WIN)
    const s = (k: 'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_creation_tokens' | 'total_tokens' | 'requests') => rows.reduce((a, m) => a + m[k], 0)
    const card = '[data-test=dash-card-requests]'
    expect(text(`${card} [data-test=dash-total]`)).toBe(compact(s('total_tokens')))
    expect(text(`${card} [data-test=dash-requests]`)).toBe(String(s('requests')))
    // the order: the total Token, then the request count, then the small breakdown
    const before = (a: string, b: string) => !!($(a)!.compareDocumentPosition($(b)!) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(before(`${card} [data-test=dash-total]`, `${card} [data-test=dash-requests]`)).toBe(true)
    expect(before(`${card} [data-test=dash-requests]`, `${card} [data-test=dash-token-parts]`)).toBe(true)
    // the two figures are the same size (one wrapper sets it)
    expect($(`${card} [data-test=dash-total]`)!.parentElement).toBe($(`${card} [data-test=dash-requests]`)!.parentElement)
    expect($(`${card} [data-test=dash-total]`)!.parentElement!.className).toContain('text-2xl')
    // the parts: input without the cache, the cache, the output; and no 合计
    const parts = text(`${card} [data-test=dash-token-parts]`)
    expect($$('[data-test=dash-token-parts] span').map((e) => e.textContent)).toEqual([`输入 ${compact(s('input_tokens'))}`, `缓存 ${compact(s('cache_read_tokens') + s('cache_creation_tokens'))}`, `输出 ${compact(s('output_tokens'))}`])
    expect(parts).toContain('输入')
    expect(text(card)).not.toContain('合计')
    expect(text(card)).not.toContain('含缓存')
    expect(s('input_tokens') + s('cache_read_tokens') + s('cache_creation_tokens') + s('output_tokens')).toBe(s('total_tokens'))
    expect(text(`${card} [data-test=stat-title]`)).toContain('区间 Token / 请求')
  })

  it('the ISL / OSL card: ISL / OSL and the average rate at the same size, no percentile table; the rate is 1000 / the average TPOT of the TTFT / TPOT card', async () => {
    await mount()
    const card = '[data-test=dash-card-isl]'
    expect($(`${card} [data-test=percentile-grid]`)).toBeNull()
    expect($(`${card} [data-test=pct-rate]`)).toBeNull()
    expect($(`${card} [data-test=dash-sequence]`)!.parentElement).toBe($(`${card} [data-test=dash-rate-avg]`)!.parentElement)
    const summary = await getLatencySummary(WIN)
    expect(summary.tpot.avg_ms).toBeGreaterThan(0)
    expect(text(`${card} [data-test=dash-rate-avg]`)).toBe(`${rateText(rateOfTpot(summary.tpot.avg_ms))}Token/s`)
    // the TTFT / TPOT card shows that same average TPOT, rounded the same way, as its second figure
    expect(text('[data-test=dash-card-latency] [data-test=stat-value]')).toContain(tpotText(summary.tpot.avg_ms))
    // and the pair reads back: the rate shown is 1000 / the TPOT shown
    const shown = Number(/\/ ([\d.]+)ms$/.exec(text('[data-test=dash-card-latency] [data-test=stat-value]'))![1])
    expect(rateText(1000 / shown)).toBe(rateText(rateOfTpot(summary.tpot.avg_ms)))
  })

  it('the TTFT / TPOT card: a Token/s row under TPOT, 1000 / TPOT for P50, P90 and P95; the rate of the ISL / OSL card is of the same statistic', async () => {
    await mount()
    const summary = await getLatencySummary(WIN)
    const grid = $('[data-test=dash-card-latency] [data-test=percentile-grid]')!
    const spans = [...grid.children].map((e) => e.textContent!.trim())
    // header (blank, P50, P90, P95), then TTFT, TPOT, Token/s, 请求耗时 rows of four
    const rowOf = (label: string) => spans.slice(spans.indexOf(label), spans.indexOf(label) + 4)
    expect(spans.filter((x) => ['TTFT', 'TPOT', 'Token/s', '请求耗时'].includes(x))).toEqual(['TTFT', 'TPOT', 'Token/s', '请求耗时'])
    expect(rowOf('TPOT')).toEqual(['TPOT', tpotText(summary.tpot.p50_ms), tpotText(summary.tpot.p90_ms), tpotText(summary.tpot.p95_ms)])
    expect(rowOf('Token/s')).toEqual(['Token/s', rateText(rateOfTpot(summary.tpot.p50_ms)), rateText(rateOfTpot(summary.tpot.p90_ms)), rateText(rateOfTpot(summary.tpot.p95_ms))])
    // every pair reads back as it is written: 1000 / the TPOT shown is the rate shown
    const tpots = rowOf('TPOT').slice(1).map((s) => Number(s.replace('ms', '')))
    expect(rowOf('Token/s').slice(1)).toEqual(tpots.map((v) => rateText(1000 / v)))
    expect(text('[data-test=dash-card-latency]')).not.toContain('P99')
  })

  it('a TPOT that is null or 0 gives no rate: dashes, never Infinity or 0', async () => {
    const body = (tpot: Record<string, number | null>) => ({
      code: 0,
      message: 'success',
      data: {
        ttft: { sample_count: 3, avg_ms: 300, p50_ms: 300, p90_ms: 400, p95_ms: 500, p99_ms: 600 },
        tpot,
        duration: { sample_count: 3, avg_ms: 900, p50_ms: 900, p90_ms: 950, p95_ms: 990, p99_ms: 999 },
        tokens_per_second: { sample_count: 3, avg: 77, p50: 77, p90: 70, p95: 60, p99: 50 }
      }
    })
    // samples, but TPOT 0 (and one column null): dashes
    await mount(DAY, () => setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/latency-summary', body: body({ sample_count: 3, avg_ms: 0, p50_ms: 0, p90_ms: null, p95_ms: 25 }) }))
    expect(text('[data-test=dash-rate-avg]')).toBe('—')
    const grid = [...$('[data-test=dash-card-latency] [data-test=percentile-grid]')!.children].map((e) => e.textContent!.trim())
    expect(grid.slice(grid.indexOf('Token/s'), grid.indexOf('Token/s') + 4)).toEqual(['Token/s', '—', '—', '40.0'])
    expect(text('[data-test=dash-card-latency]')).not.toMatch(/Infinity|NaN/)
    expect(text('[data-test=dash-card-isl]')).not.toMatch(/Infinity|NaN/)
    // the server's own tokens_per_second is not what is shown
    expect(text('[data-test=dash-card-isl]')).not.toContain('77')
  })

  it('no TPOT sample at all: no Token/s row, the average rate is a dash and the card says there is no stream', async () => {
    const none = { sample_count: 0, avg_ms: null, p50_ms: null, p90_ms: null, p95_ms: null, p99_ms: null }
    await mount(DAY, () =>
      setMockFault({
        method: 'GET',
        path: '/gatex/admin/dashboard/latency-summary',
        body: { code: 0, message: 'success', data: { ttft: { ...none, sample_count: 2, avg_ms: 300, p50_ms: 300, p90_ms: 300, p95_ms: 300 }, tpot: none, duration: none, tokens_per_second: { sample_count: 0, avg: null, p50: null, p90: null, p95: null, p99: null } } }
      })
    )
    expect(text('[data-test=dash-rate-avg]')).toBe('—')
    expect($('[data-test=dash-rate-none]')).not.toBeNull()
    expect($('[data-test=pct-rate]')).toBeNull()
  })

  it('a drill-down is asked for the window the page is on: a rolling one stays rolling (range=24h), a fixed one is named', async () => {
    const { router } = await mount('/platform/dashboard')
    click($$('[data-test=dash-model-link]')[0])
    await waitFor(() => router.currentRoute.value.path === '/platform/dashboard/models')
    expect(router.currentRoute.value.query.range).toBe('24h')
    expect(router.currentRoute.value.query.start).toBeUndefined()
    cleanup()
    cap.stop()
    const fixed = await mount()
    click($$('[data-test=dash-user-link]')[0])
    await waitFor(() => fixed.router.currentRoute.value.path.startsWith('/platform/dashboard/users/'))
    expect(fixed.router.currentRoute.value.query.range).toBeUndefined()
    expect(fixed.router.currentRoute.value.query.start).toBe('2026-11-20T00:00')
  })

  it('a window that does not end at midnight counts only its own minutes, not the hours around them', async () => {
    await mount('/platform/dashboard?start=2026-11-20T14:30&end=2026-11-21T14:30&granularity=hour')
    // the 15:20 of the first day and the 09:20 and 10:20 of the second
    expect(text('[data-test=dash-requests]')).toBe('15')
  })

  it('no window in the address: the last 24 hours, rolling, kept out of the address; granularity by hour', async () => {
    const { router } = await mount('/platform/dashboard')
    expect(router.currentRoute.value.query).toEqual({ granularity: 'hour' })
    const a = gx('latency-summary')[0].params
    expect(Date.parse(String(a.end_time)) - Date.parse(String(a.start_time))).toBe(86400000)
  })

  it('every dashboard read names the dashboard\'s zone (the server\'s), not only the browser\'s', async () => {
    await mount()
    const zone = String(gx('models')[0].params.timezone)
    expect(zone.length).toBeGreaterThan(0)
    // (the system cards' read has no parameters of its own, and carries the browser's zone like any other GET)
    for (const c of cap.calls.filter((x) => /\/admin\/dashboard\/(trend|models|latency|users-ranking)/.test(x.url))) expect(c.params.timezone, c.url).toBe(zone)
  })

  it('refresh reads every block again (the system cards too), and moves a rolling window', async () => {
    await mount('/platform/dashboard')
    click($('[data-test=dash-refresh]'))
    await waitFor(() => up('stats').length === 2 && gx('users-ranking').length === 2 && gx('models').length === 2 && up('trend').length === 2 && gx('latency-summary').length === 2)
    await ready()
  })

  it('a fixed window is read again as it is, nothing kept from before', async () => {
    await mount()
    click($('[data-test=dash-refresh]'))
    await waitFor(() => gx('latency-summary').length === 2 && up('stats').length === 2 && up('trend').length === 2 && gx('latency-trend').length === 2)
    expect(gx('latency-summary')[1].params).toMatchObject(gx('latency-summary')[0].params)
    await ready()
  })

  it('by day reads the chart by day; the figures are the same model split, read once', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=day')
    expect(up('trend').map((c) => c.params.granularity)).toEqual(['day'])
    expect(gx('models')).toHaveLength(1)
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
  it('a typed window waits to be applied: typing asks nothing; the button applies it, every block asks again, the address follows', async () => {
    const { router } = await mount()
    const start = $('[data-test=dash-start]') as HTMLInputElement
    setInput(start, '2026-11-19T08:15')
    await flushPromises()
    expect(gx('latency-summary')).toHaveLength(1)
    click($('[data-test=dash-apply]'))
    await waitFor(() => gx('latency-summary').length === 2)
    await ready()
    expect(gx('latency-summary')[1].params).toMatchObject({ start_time: '2026-11-19T08:15', end_time: '2026-11-21T00:00' })
    expect(gx('models')[1].params).toMatchObject({ start_time: '2026-11-19T08:15' })
    expect(up('trend')[1].params).toMatchObject({ start_date: '2026-11-19', end_date: '2026-11-20' })
    expect(up('stats')).toHaveLength(1)
    expect(router.currentRoute.value.query).toMatchObject({ start: '2026-11-19T08:15', end: '2026-11-21T00:00' })
  })

  it('Enter in a field, or leaving it, applies the window too', async () => {
    await mount()
    const end = $('[data-test=dash-end]') as HTMLInputElement
    setInput(end, '2026-11-21T06:00')
    end.dispatchEvent(new Event('blur'))
    await waitFor(() => gx('latency-summary').length === 2)
    await ready()
    expect(gx('latency-summary')[1].params.end_time).toBe('2026-11-21T06:00')
    setInput(end, '2026-11-21T07:00')
    ;($('[data-test=dash-window-form]') as HTMLFormElement).dispatchEvent(new Event('submit', { cancelable: true }))
    await waitFor(() => gx('latency-summary').length === 3)
    await ready()
  })

  it('an end before the start, or a window over 93 days, is refused with its reason and asks nothing', async () => {
    await mount()
    const end = $('[data-test=dash-end]') as HTMLInputElement
    setInput(end, '2026-11-19T00:00')
    click($('[data-test=dash-apply]'))
    await flushPromises()
    expect(text('[data-test=dash-range-error]')).toBe('结束时间须晚于开始时间')
    const start = $('[data-test=dash-start]') as HTMLInputElement
    setInput(end, '2026-11-21T00:00')
    setInput(start, '2026-01-01T00:00')
    click($('[data-test=dash-apply]'))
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

  it('the granularity switch re-reads the trends only, and back to a granularity already read asks nothing', async () => {
    const { router } = await mount()
    click($('[data-test=dash-granularity] [data-value=day]'))
    await waitFor(() => up('trend').length === 2 && gx('latency-trend').length === 2)
    await ready()
    expect(gx('latency-summary')).toHaveLength(1)
    expect(gx('models')).toHaveLength(1)
    expect(gx('users-ranking')).toHaveLength(1)
    expect(router.currentRoute.value.query.granularity).toBe('day')
    click($('[data-test=dash-granularity] [data-value=hour]'))
    await ready()
    expect(up('trend')).toHaveLength(2)
    expect(gx('latency-trend')).toHaveLength(2)
    expect($$('[data-test=dash-token-trend] [data-test=chart-hover]')).toHaveLength(24)
    expect(router.currentRoute.value.query.granularity).toBe('hour')
  })
})

describe('PlatformDashboardView: what is shown', () => {
  it('the system cards: keys, providers (异常 = in error only), members active today, average response with RPM and TPM', async () => {
    await mount()
    const card = (k: string) => text(`[data-test=dash-card-${k}]`)
    expect(card('keys')).toContain('31')
    expect(card('keys')).toContain('启用 27')
    expect(card('accounts')).toContain('正常 4 · 异常 1')
    expect(card('activeUsers')).toContain('今日活跃成员')
    expect(card('activeUsers')).toContain('9')
    expect(card('activeUsers')).toContain('共 42 个成员')
    expect(card('duration')).toContain('RPM 12 · TPM 48K')
    expect($('[data-test=dash-system]')!.textContent).not.toMatch(/NaN|undefined/)
  })

  it('a card\'s help opens by click or Enter, not only on hover; the account help names rate-limited and overloaded', async () => {
    await mount()
    const trigger = $('[data-test=dash-card-accounts] [data-test=stat-help-trigger]') as HTMLButtonElement
    expect(trigger.tagName).toBe('BUTTON')
    const tip = () => $$('[role=tooltip]').find((e) => e.textContent!.includes('限流'))
    expect(tip() === undefined || (tip() as HTMLElement).style.display === 'none').toBe(true)
    click(trigger)
    await waitFor(() => !!tip() && (tip() as HTMLElement).style.display !== 'none')
    expect(tip()!.textContent).toContain('限流 1')
    expect(tip()!.textContent).toContain('过载 0')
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

  it('the range cards: requests and tokens, ISL / OSL with the output rate, the cache hit rate, TTFT / TPOT with P50 P90 P95 (no P99)', async () => {
    await mount()
    const rows = await getModelStats(WIN)
    const sum = (k: 'requests' | 'input_tokens' | 'output_tokens' | 'cache_read_tokens' | 'cache_creation_tokens' | 'total_tokens') => rows.reduce((s, p) => s + p[k], 0)
    expect(text('[data-test=dash-card-requests]')).toContain(String(sum('requests')))
    const totalInput = sum('input_tokens') + sum('cache_creation_tokens') + sum('cache_read_tokens')
    expect(totalInput + sum('output_tokens')).toBe(sum('total_tokens'))
    const rate = ((sum('cache_read_tokens') / totalInput) * 100).toFixed(1)
    expect(text('[data-test=dash-card-cache]')).toContain(`${rate}%`)
    expect(text('[data-test=dash-card-isl]')).toContain(`${compact(totalInput / sum('requests'))} / ${compact(sum('output_tokens') / sum('requests'))}`)
    expect($('[data-test=dash-rate-avg]')!.textContent).toMatch(/^\d+(\.\d)?Token\/s$/)
    const grid = text('[data-test=dash-card-latency]')
    for (const w of ['P50', 'P90', 'P95', 'TTFT', 'TPOT', 'Token/s', '请求耗时']) expect(grid).toContain(w)
    expect(grid).not.toContain('P99')
    expect(grid).not.toMatch(/NaN|undefined/)
    // the rate is on the TTFT / TPOT card only (as a table row), not as a table of the ISL / OSL card
    expect($$('[data-test=dash-card-latency] [data-test=pct-rate]')).toHaveLength(1)
    expect($$('[data-test=dash-card-isl] [data-test=pct-rate]')).toHaveLength(0)
  })

  it('the TTFT trend: upstream tokens and GateX latency meet on the bucket key; a bucket with no latency is a gap, not a zero; the help says tokens include cache', async () => {
    await mount()
    const lat = await getLatencyTrend({ ...WIN, granularity: 'hour' })
    const nine = lat.buckets.find((b) => b.date === '2026-11-20 09:00')!
    expect(nine.average_ttft_ms).not.toBeNull()
    const ms = nine.average_ttft_ms!
    const shown = ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
    expect($$('[data-test=dash-ttft-trend] [data-test=chart-hover]')).toHaveLength(24)
    expect(chartTitle('dash-ttft-trend', '11-20 09:00')).toContain(`平均 TTFT ${shown}`)
    expect(chartTitle('dash-ttft-trend', '11-20 11:00')).toMatch(/总 Token 0 · 平均 TTFT -/)
    expect($$('[data-test=dash-ttft-trend] [data-test=chart-legend] li').map((l) => l.textContent!.trim())).toEqual(['总 Token', '平均 TTFT'])
    expect($('[data-test=ttft-help-trigger]')!.getAttribute('title')).toContain('含缓存读写')
    // the left axis is named in the unit of the tokens it measures (compact), not as a raw count
    expect(text('[data-test=dash-ttft-trend] [data-test=chart-axis-left]')).toMatch(/^\d+(\.\d)?K$/)
    expect(text('[data-test=dash-ttft-trend] [data-test=chart-axis-right]')).toMatch(/^\d+ms$|^\d+(\.\d)?s$/)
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
    const split = await getModelStats(WIN)
    expect(names).toEqual(split.map((m) => m.model))
    // by the `model` column: a mapped model is its requested name (its mapped name is in upstream_model only), one row with the unmapped requests
    expect(new Set(names)).toEqual(new Set(['claude-sonnet-4-5', 'gpt-5', 'claude-haiku-4-5']))
    expect($$('[data-test=dash-models] [data-test=chart-arc]').length).toBeGreaterThan(0)
    click($$('[data-test=dash-model-link]').find((e) => e.textContent === 'gpt-5'))
    await waitFor(() => router.currentRoute.value.path === '/platform/dashboard/models')
    expect(router.currentRoute.value.query).toMatchObject({ model: 'gpt-5', start: '2026-11-20T00:00', end: '2026-11-21T00:00', granularity: 'hour' })
  })

  it('the model filter narrows the trend, the cards and the split here, and the ranking; the model split is not read again', async () => {
    const { router } = await mount()
    await pickOption('dash-model', 'gpt-5')
    await waitFor(() => up('trend').length === 2 && gx('latency-summary').length === 2 && gx('latency-trend').length === 2 && gx('users-ranking').length === 2)
    await ready()
    expect(up('trend')[1].params.model).toBe('gpt-5')
    expect(gx('latency-summary')[1].params.model).toBe('gpt-5')
    expect(gx('latency-trend')[1].params.model).toBe('gpt-5')
    expect(gx('users-ranking')[1].params.model).toBe('gpt-5')
    expect(gx('models')).toHaveLength(1)
    expect($$('[data-test=dash-model-link]').map((e) => e.textContent)).toEqual(['gpt-5'])
    expect(router.currentRoute.value.query.model).toBe('gpt-5')
    // gpt-5 is the Bob and Admin rows: 2 requests in each of the 3 slots
    expect(text('[data-test=dash-requests]')).toBe('6')
    // only those two people are in the ranking now
    expect($$('[data-test=dash-user-row]')).toHaveLength(2)
  })

  it('the models the filter offers are the split\'s own (the raw column the other reads filter by)', async () => {
    await mount()
    click(document.getElementById('dash-model'))
    await waitFor(() => $$('[role=option]').length > 0)
    expect($$('[role=option]').map((o) => o.textContent!.trim()).sort()).toEqual(['claude-haiku-4-5', 'claude-sonnet-4-5', 'gpt-5'])
  })

  it('the model comes from the address', async () => {
    await mount(`${DAY}&model=gpt-5`)
    expect(up('trend')[0].params.model).toBe('gpt-5')
    expect(gx('latency-summary')[0].params.model).toBe('gpt-5')
    expect(gx('users-ranking')[0].params.model).toBe('gpt-5')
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
    expect(router.currentRoute.value.query.sort_by).toBe('cost')
    expect(router.currentRoute.value.query.sort).toBeUndefined()
    click($('[data-test=dash-users-sort] [data-value=tokens]'))
    await waitFor(() => gx('users-ranking').length === 3)
    expect(gx('users-ranking')[2].params.sort_by).toBe('tokens')
  })

  it('the ranking\'s columns as AIStack\'s: requests, input, output, total Token; the cost only when the order is by cost', async () => {
    await mount()
    const heads = () => $$('[data-test=dash-users-table] thead th').map((h) => h.textContent!.trim())
    expect(heads()).toEqual(['排名', '用户', '调用次数', '输入 Token', '输出 Token', '合计 Token'])
    const res = await getUsersRanking({ ...WIN, sort_by: 'requests', limit: 10 })
    const top = res.ranking[0]
    const row = $$('[data-test=dash-user-row]')[0]
    expect(row.querySelector('[data-test=dash-user-input]')!.textContent).toBe(compact(top.input_tokens + top.cache_creation_tokens + top.cache_read_tokens))
    expect(row.querySelector('[data-test=dash-user-output]')!.textContent).toBe(compact(top.output_tokens))
    expect(row.querySelector('[data-test=dash-user-total]')!.textContent).toBe(compact(top.tokens))
    expect($('[data-test=dash-user-cost]')).toBeNull()
    click($('[data-test=dash-users-sort] [data-value=cost]'))
    await waitFor(() => !!$('[data-test=dash-users-cost-head]'))
    await ready()
    expect(heads().at(-1)).toBe('费用')
    expect($$('[data-test=dash-user-cost]')[0].textContent).toMatch(/^\$\d/)
  })

  it('the ranking order is `sort_by` in the address; the old `sort` is still read', async () => {
    await mount(`${DAY}&sort=tokens`)
    expect(gx('users-ranking')[0].params.sort_by).toBe('tokens')
    expect($('[data-test=dash-users] [aria-pressed=true]')!.textContent!.trim()).toBe('按 Token 数')
    cleanup()
    cap.stop()
    const { router } = await mount(`${DAY}&sort_by=cost`)
    expect(gx('users-ranking')[0].params.sort_by).toBe('cost')
    expect(router.currentRoute.value.query.sort_by).toBe('cost')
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

  it('the platform administrator sees the 全平台 / 团队 / 我的 tabs (全平台 current), and no AIStack-only block', async () => {
    await mount()
    expect($$('[data-test=dashboard-tabs] a').map((a) => [a.textContent!.trim(), a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual([
      ['全平台', '/platform/dashboard', 'page'],
      ['团队', '/team/dashboard', null],
      ['我的', '/dashboard', null]
    ])
    expect($('main, body')!.textContent).not.toMatch(/场景使用|导出|GPU/)
  })

  it('the skeleton of the range cards has as many blocks as there are cards', async () => {
    cap = captureRequests()
    await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, DAY)
    await waitFor(() => !!$('[data-test=dash-range-cards]'))
    const cards = () => $$('[data-test=dash-range-cards] > *').length
    const first = cards()
    await ready()
    expect(first).toBe(4)
    expect(cards()).toBe(4)
  })
})

describe('PlatformDashboardView: a block fails on its own', () => {
  const fault = (path: string, times = 1) => setMockFault({ method: 'GET', path, status: 500, body: { code: 500, message: 'boom' }, times })

  it('the trend fails: both trend blocks say so, with a retry; the cards and the rest are there', async () => {
    await mount(DAY, () => fault('/admin/dashboard/trend'))
    expect($('[data-test=dash-ttft-trend-error]')).not.toBeNull()
    expect($('[data-test=dash-token-trend-error]')).not.toBeNull()
    expect($('[data-test=dash-tokens-error]')).toBeNull()
    expect($('[data-test=dash-card-latency]')).not.toBeNull()
    expect($$('[data-test=dash-user-row]')).toHaveLength(4)
    click(btn('重试', $('[data-test=dash-token-trend-error]')!))
    await waitFor(() => !$('[data-test=dash-token-trend-error]') && up('trend').length === 2)
  })

  it('the model split fails: the token cards and the split say so; the latency card, the trends and the ranking are there', async () => {
    await mount(DAY, () => fault('/gatex/admin/dashboard/models'))
    expect($('[data-test=dash-tokens-error]')).not.toBeNull()
    expect($('[data-test=dash-models-error]')).not.toBeNull()
    expect($('[data-test=dash-card-latency]')).not.toBeNull()
    expect($$('[data-test=dash-token-trend] [data-test=chart-hover]')).toHaveLength(24)
    expect($$('[data-test=dash-user-row]')).toHaveLength(4)
    click(btn('重试', $('[data-test=dash-tokens-error]')!))
    await waitFor(() => !$('[data-test=dash-tokens-error]') && !$('[data-test=dash-models-error]') && gx('models').length === 2)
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

  it('the system cards and the ranking each fail alone', async () => {
    await mount(DAY, () => {
      fault('/admin/dashboard/stats')
      fault('/gatex/admin/dashboard/users-ranking')
    })
    for (const id of ['dash-system-error', 'dash-users-error']) expect($(`[data-test=${id}]`)).not.toBeNull()
    expect($('[data-test=dash-card-requests]')).not.toBeNull()
    expect($('[data-test=dash-token-trend] [data-test=chart-multi]')).not.toBeNull()
    click(btn('重试', $('[data-test=dash-users-error]')!))
    await waitFor(() => !!$('[data-test=dash-users-table]'))
  })

  it('an empty platform: no data in every block, no error, no NaN', async () => {
    const empty = (key: string, more: object = {}) => ({ code: 0, message: 'success', data: { [key]: null, ...more } })
    await mount(DAY, () => {
      setMockFault({ method: 'GET', path: '/admin/dashboard/trend', body: empty('trend') })
      setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/models', body: empty('models') })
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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import { setMockFlags } from '@/api/mock/adminData'
import { getZone } from '@/utils/serverZone'
import { wallToMs } from '@/utils/zoned'
import { setMockServerTimezone } from '@/api/mock/zone'
import { mockFireAlert } from '@/api/mock/platformData'
import { useFeaturesStore } from '@/stores/features'
import { setServerZone } from '@/utils/serverZone'
import { browserZone, dayText, offsetAt } from '@/utils/zoned'
import { errorSummary, setMockProviderErrors } from '@/api/mock/providersData'
import { formatNumber } from '@/components/house'
import { opsWindow, zonedBucketLabel } from '../dashboardOps'
import { regroupSnapshot, zonedDayLabel } from '../opsRegroup'
import DashboardView from '../DashboardView.vue'
import PlatformDashboardView from '../PlatformDashboardView.vue'
import TeamDashboardView from '../../team/TeamDashboardView.vue'
import { $, $$, captureRequests, click, mountView, pickOption, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

/** The reads of the block: upstream's ops reads, and `error-summary` (GateX's own, of the dashboard's window). */
const ops = (name: string) => (name === 'error-summary' ? cap.where('GET', ERROR_SUMMARY) : cap.where('GET', `/admin/ops/${name}`))
const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const HOUR = 3600_000
const DAY = 24 * HOUR
const UPSTREAM_READS = ['dashboard/snapshot-v2', 'dashboard/latency-histogram', 'alert-events']
const OPS_READS = [...UPSTREAM_READS, 'error-summary']
const ERROR_SUMMARY = '/gatex/admin/dashboard/error-summary'
const buckets = () => $$('[data-test=ops-error-dist] [data-test=ops-error-bucket]')
/** The first line of each column's title: its bucket key and its errors. */
const bucketTitles = () => buckets().map((c) => c.getAttribute('title')!.split('\n')[0])
/** The labels of the x axis of a trend (its hover zones). */
const axisOf = (card: string) => $$(`[data-test=${card}] [data-test=chart-hover]`).map((h) => h.getAttribute('title')!.split(' · ')[0])

/** The dashboard has answered: its own blocks and the ops panels are no longer reading. */
const ready = async () => {
  await waitFor(() => !!$('[data-test=dash-users-table], [data-test=dash-users-empty], [data-test=dash-users-error]') && !$('[data-test=dash-ops] .gx-skeleton') && !!$('[data-test=dash-refresh]') && !$('[data-test=dash-refresh]')!.hasAttribute('aria-busy'))
  await flushPromises()
}

async function mount(url = '/platform/dashboard?range=24h', setup?: () => void) {
  cap = captureRequests()
  const r = await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, url, async () => setup?.())
  await ready()
  return r
}

beforeEach(() => {
  con = spyConsole()
})
afterEach(() => {
  setMockFlags({ ops_monitoring_enabled: true })
  setMockServerTimezone(null)
  setMockProviderErrors(null)
  setServerZone(null)
  cap?.stop()
  con.restore()
  cleanup()
})

describe('仪表盘 · 运维面板', () => {
  it('five panels under Top 10: the trends, the errors, then latency and alerts', async () => {
    await mount()
    const dom = (sel: string) => $(sel)!
    for (const sel of ['[data-test=ops-throughput-trend]', '[data-test=ops-error-trend]', '[data-test=ops-latency]', '[data-test=ops-error-dist]', '[data-test=dash-alerts]']) expect($(sel), sel).toBeTruthy()
    const after = (a: string, b: string) => !!(dom(a).compareDocumentPosition(dom(b)) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(after('[data-test=dash-users]', '[data-test=ops-throughput-trend]')).toBe(true)
    expect(after('[data-test=ops-throughput-trend]', '[data-test=ops-error-trend]')).toBe(true)
    expect(after('[data-test=ops-error-trend]', '[data-test=ops-error-dist]')).toBe(true)
    expect(after('[data-test=ops-error-dist]', '[data-test=ops-latency]')).toBe(true)
    expect(after('[data-test=ops-latency]', '[data-test=dash-alerts]')).toBe(true)
    expect(text('[data-test=ops-throughput-trend]')).toContain('实时吞吐')
    expect(text('[data-test=ops-error-trend]')).toContain('错误趋势')
    expect(text('[data-test=ops-latency]')).toContain('延迟分布')
    expect(text('[data-test=ops-error-dist]')).toContain('错误分布')
    expect(text('[data-test=dash-alerts]')).toContain('告警事件')
    // the dashboard has no platform / group filter: the trends carry no chips; the error list is the ops page's
    expect($$('[data-test=ops-chip]')).toHaveLength(0)
    expect($('[data-test=ops-all-errors]')).toBeNull()
    expect($('[data-test=ops-error-reason-open]')).toBeNull()
  })

  it('the alert table: time, level and state, the rule, title and description, how long', async () => {
    await mount()
    const rows = $$('[data-test=dash-alert]')
    expect(rows.length).toBeGreaterThan(2)
    const first = rows[0]
    expect(first.querySelector('[data-test=dash-alert-severity]')!.textContent).toContain('P0')
    expect(first.querySelector('[data-test=dash-alert-status]')!.textContent).toContain('告警中')
    expect(first.textContent).toContain('错误率过高')
    expect(first.textContent).toContain('error rate above 5% for 5 minutes')
    expect(first.textContent).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
    // the resolved one: its life is the time it fired
    const resolved = rows.find((r) => r.textContent!.includes('P99 延迟升高'))!
    expect(resolved.textContent).toContain('已恢复')
    expect(resolved.textContent).toContain('20m')
    // newest first
    const times = rows.map((r) => r.querySelector('td')!.textContent!.trim())
    expect(times).toEqual([...times].sort().reverse())
  })

  it('the errors of the window: the total, what counts against the SLA and what does not, by class; the server\'s figures', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day')
    const zone = getZone()
    const want = errorSummary(wallToMs(2026, 11, 20, 0, 0, zone), wallToMs(2026, 11, 23, 0, 0, zone), zone, false)
    expect(text('[data-test=ops-error-total]')).toBe(formatNumber(want.total!))
    expect(text('[data-test=ops-error-sla]')).toBe(formatNumber(want.sla!))
    expect(text('[data-test=ops-error-not-sla]')).toBe(formatNumber(want.total! - want.sla!))
    // every class is named, with its count, under the figure it belongs to
    const classes = $$('[data-test=ops-error-class]')
    expect(classes.map((c) => c.getAttribute('data-class'))).toEqual(['upstream', 'upstream_429', 'upstream_529', 'platform', 'client', 'business_limited', 'stream_blocked'])
    expect(classes.map((c) => c.textContent!.replace(/\s+/g, ''))).toEqual(
      (['upstream', 'upstream_429', 'upstream_529', 'platform', 'client', 'business_limited', 'stream_blocked'] as const).map((k, i) => `${['上游错误', '上游429', '上游529', '平台错误', '请求错误', '业务限制', '流中拦截'][i]}${formatNumber(want.classes![k])}`)
    )
    expect($('[data-test=ops-error-sla]')!.closest('div')!.parentElement!.textContent).toContain('上游 429')
    expect($('[data-test=ops-error-not-sla]')!.closest('div')!.parentElement!.textContent).toContain('业务限制')
    expect($('[data-test=ops-error-split]')).toBeTruthy()
    expect(text('[data-test=ops-error-recovered]')).toContain(`另有 ${formatNumber(want.recovered!.total)} 次上游失败`)
    // no request-errors list nor upstream's distribution is read
    expect(ops('request-errors')).toHaveLength(0)
    expect(ops('dashboard/error-distribution')).toHaveLength(0)
  })

  it('the reasons: a plain name and what it means, the count, share, codes and classes; the rest is 其他（HTTP …）', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day')
    const zone = getZone()
    const want = errorSummary(wallToMs(2026, 11, 20, 0, 0, zone), wallToMs(2026, 11, 23, 0, 0, zone), zone, false)
    const rows = $$('[data-test=ops-error-reason]')
    expect(rows.map((r) => r.getAttribute('data-reason'))).toEqual(want.reasons.map((r) => r.key))
    const row = (key: string) => rows.find((r) => r.getAttribute('data-reason') === key)!
    const server = row('upstream_server_error')
    const cells = [...server.querySelectorAll('td')].map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
    expect(server.querySelector('td > span')!.textContent).toBe('上游服务出错')
    expect(server.querySelector('td > div')!.textContent).toBe('上游服务商返回 5xx，问题在服务商一侧。')
    const stat = want.reasons.find((r) => r.key === 'upstream_server_error')!
    expect(cells[1]).toBe(formatNumber(stat.count))
    expect(cells[2]).toBe(`${((stat.count / want.total!) * 100).toFixed(1)}%`)
    expect(cells[3]).toBe('502')
    expect(cells[4]).toBe('上游错误')
    // a reason of two classes names both
    expect(row('no_available_account').textContent).toContain('平台错误')
    expect(row('no_available_account').textContent).toContain('业务限制')
    expect(row('other').textContent).toContain('其他（HTTP 418）')
    expect(row('content_blocked').textContent).toContain('内容被拦截')
  })

  it('a column a day of the server, or an hour: the request carries the granularity and the server\'s zone', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day')
    expect(ops('error-summary')).toHaveLength(1)
    expect(ops('error-summary')[0].params).toMatchObject({ start_time: '2026-11-20T00:00', end_time: '2026-11-23T00:00', granularity: 'day' })
    expect(typeof ops('error-summary')[0].params.timezone).toBe('string')
    expect(ops('error-summary')[0].params.model).toBeUndefined()
    expect(bucketTitles().map((t) => t.slice(0, 10))).toEqual(['2026-11-20', '2026-11-21', '2026-11-22'])
    expect(text('[data-test=ops-error-axis]')).toContain('11-20')

    cap.stop()
    cleanup()
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour')
    expect(ops('error-summary')[0].params).toMatchObject({ granularity: 'hour' })
    expect(bucketTitles()).toHaveLength(24)
    expect(bucketTitles()[0]).toMatch(/^2026-11-20 00:00: \d/)
    expect(bucketTitles()[23]).toMatch(/^2026-11-20 23:00: \d/)
    // the hours of one day are written without the date
    expect(text('[data-test=ops-error-axis]')).toContain('00:00')
    expect(text('[data-test=ops-error-axis]')).not.toContain('11-20')
  })

  it('the model of the dashboard narrows the errors: read again with it, and named beside the title', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day&model=gpt-5')
    expect(ops('error-summary')[0].params).toMatchObject({ model: 'gpt-5' })
    expect(text('[data-test=ops-error-scope]')).toBe('gpt-5')
    const zone = getZone()
    const want = errorSummary(wallToMs(2026, 11, 20, 0, 0, zone), wallToMs(2026, 11, 23, 0, 0, zone), zone, false, { model: 'gpt-5' })
    expect(text('[data-test=ops-error-total]')).toBe(formatNumber(want.total!))
  })

  it('no errors in the window: zeros and "no errors" (the log is there)', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day&model=claude-haiku-4-5')
    expect(text('[data-test=ops-error-total]')).toBe('0')
    expect($('[data-test=ops-dist-empty]')).toBeTruthy()
    expect($('[data-test=ops-error-chart]')).toBeNull()
    expect($('[data-test=ops-error-unavailable]')).toBeNull()
  })

  it('errors unavailable: a dash with the reason, never 0 nor "no errors"; the other panels are as they are', async () => {
    await mount('/platform/dashboard?range=24h', () => setMockProviderErrors({ available: false, reason: 'ops_disabled' }))
    for (const sel of ['ops-error-total', 'ops-error-sla', 'ops-error-not-sla']) {
      expect(text(`[data-test=${sel}]`), sel).toBe('—')
      expect($(`[data-test=${sel}]`)!.getAttribute('title'), sel).toContain('运维监控未开启')
    }
    expect(text('[data-test=ops-error-unavailable]')).toContain('运维监控未开启')
    expect($('[data-test=ops-dist-empty]')).toBeNull()
    expect($('[data-test=ops-error-chart]')).toBeNull()
    expect($('[data-test=ops-error-reasons]')).toBeNull()
    expect($$('[data-test=dash-alert]').length).toBeGreaterThan(0)
  })

  it('a window older than the error log is kept: the dash says so', async () => {
    await mount('/platform/dashboard?range=24h', () => setMockProviderErrors({ available: false, reason: 'before_retention', retention_days: 30 }))
    expect(text('[data-test=ops-error-total]')).toBe('—')
    expect(text('[data-test=ops-error-unavailable]')).toContain('保留期')
  })

  it('the error summary fails: only that panel is an error, and its retry reads it again', async () => {
    await mount('/platform/dashboard?range=24h', () => setMockFault({ method: 'GET', path: ERROR_SUMMARY, status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=ops-dist-error]')).toBeTruthy()
    expect($('[data-test=ops-latency] [data-test=chart-bar]')).toBeTruthy()
    click($('[data-test=ops-dist-error] button'))
    await waitFor(() => buckets().length > 0)
    expect(ops('error-summary')).toHaveLength(2)
  })
})

describe('仪表盘 · 运维面板: the trends follow 按小时 / 按天', () => {
  it('by day: the throughput and error trends are a point a day of the server, their counts kept', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day')
    expect(axisOf('ops-throughput-trend')).toEqual(['11-20', '11-21', '11-22'])
    expect(axisOf('ops-error-trend')).toEqual(['11-20', '11-21', '11-22'])
  })

  it('by hour: a point an hour of the server (upstream\'s five-minute buckets gathered)', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour')
    const axis = axisOf('ops-throughput-trend')
    expect(axis).toHaveLength(24)
    expect(axis[0]).toBe('11-20 00:00')
    expect(axis[23]).toBe('11-20 23:00')
    expect(axisOf('ops-error-trend')).toEqual(axis)
  })

  it('switching the granularity gathers the trends again without reading them again', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=hour')
    expect(axisOf('ops-throughput-trend')).toHaveLength(72)
    await pickOption('dash-granularity', '按天')
    await waitFor(() => axisOf('ops-throughput-trend').length === 3)
    expect(ops('dashboard/snapshot-v2')).toHaveLength(1)
  })

  it('regroupSnapshot: counts add up, rates are the average, the breakdowns stay', () => {
    setServerZone('Asia/Shanghai')
    const p = (iso: string, requests: number, qps: number) => ({ bucket_start: iso, request_count: requests, token_consumed: requests * 10, switch_count: 1, qps, tps: qps * 10 })
    const e = (iso: string, n: number) => ({ bucket_start: iso, error_count_total: n, business_limited_count: 0, error_count_sla: n, upstream_error_count_excl_429_529: n, upstream_429_count: 0, upstream_529_count: 0 })
    // 15:55 UTC and 16:05 UTC are 23:55 on the 20th and 00:05 on the 21st in Shanghai
    const snap = {
      generated_at: '',
      overview: {} as never,
      throughput_trend: { bucket: '5m', points: [p('2026-11-20T15:50:00Z', 2, 1), p('2026-11-20T15:55:00Z', 4, 3), p('2026-11-20T16:05:00Z', 6, 5)], by_platform: [{ platform: 'openai', request_count: 12, token_consumed: 1 }] },
      error_trend: { bucket: '5m', points: [e('2026-11-20T15:50:00Z', 1), e('2026-11-20T15:55:00Z', 2), e('2026-11-20T16:05:00Z', 3)] }
    }
    const byDay = regroupSnapshot(snap, 'day')!
    expect(byDay.throughput_trend.points!.map((x) => [zonedDayLabel(x.bucket_start), x.request_count, x.token_consumed, x.switch_count, x.qps])).toEqual([
      ['11-20', 6, 60, 2, 2],
      ['11-21', 6, 60, 1, 5]
    ])
    expect(byDay.error_trend.points!.map((x) => x.error_count_sla)).toEqual([3, 3])
    expect(byDay.throughput_trend.by_platform).toEqual(snap.throughput_trend.by_platform)
    const byHour = regroupSnapshot(snap, 'hour')!
    expect(byHour.throughput_trend.points!.map((x) => zonedBucketLabel(x.bucket_start, true))).toEqual(['11-20 23:00', '11-21 00:00'])
    expect(regroupSnapshot(null, 'day')).toBeNull()
  })
})

describe('仪表盘 · 运维面板: the window', () => {
  it('every read takes the dashboard\'s window as an explicit start and end, never a preset', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour')
    const zone = getZone()
    const start = new Date(wallToMs(2026, 11, 20, 0, 0, zone)).toISOString()
    const end = new Date(wallToMs(2026, 11, 21, 0, 0, zone)).toISOString()
    for (const name of UPSTREAM_READS) {
      expect(ops(name), name).toHaveLength(1)
      expect(ops(name)[0].params, name).toMatchObject({ start_time: start, end_time: end })
      expect(ops(name)[0].params.time_range, name).toBeUndefined()
    }
    // the error summary is GateX's read: the window as the dashboard's other GateX reads take it
    expect(ops('error-summary')).toHaveLength(1)
    expect(ops('error-summary')[0].params).toMatchObject({ start_time: '2026-11-20T00:00', end_time: '2026-11-21T00:00', granularity: 'hour' })
    expect(ops('alert-events')[0].params).toMatchObject({ limit: 50 })
    // and nothing is asked of the ops reads the panels do not show
    expect(ops('dashboard/error-distribution')).toHaveLength(0)
    expect(ops('dashboard/throughput-trend')).toHaveLength(0)
  })

  it('a rolling window is the last 24 hours up to now; a longer window than ops answers keeps its end and the last 30 days', async () => {
    await mount()
    const p = ops('dashboard/snapshot-v2')[0].params
    expect(Date.parse(String(p.end_time)) - Date.parse(String(p.start_time))).toBe(DAY)
    expect(Math.abs(Date.now() - Date.parse(String(p.end_time)))).toBeLessThan(60_000)

    cap.stop()
    cleanup()
    await mount('/platform/dashboard?start=2026-10-01T00:00&end=2026-11-21T00:00&granularity=day')
    const q = ops('dashboard/snapshot-v2')[0].params
    expect(Date.parse(String(q.end_time))).toBe(wallToMs(2026, 11, 21, 0, 0, getZone()))
    expect(Date.parse(String(q.end_time)) - Date.parse(String(q.start_time))).toBe(30 * DAY)
    expect(Date.parse(String(ops('alert-events')[0].params.start_time))).toBe(Date.parse(String(q.start_time)))
  })

  it('the granularity and the model read the error summary again, not upstream\'s panels; a refresh of a fixed window reads all', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour')
    const counts = () => OPS_READS.map((n) => ops(n).length)
    expect(counts()).toEqual([1, 1, 1, 1])
    // the granularity: the trends of the dashboard and the error summary are read again, upstream's ops panels are not
    await pickOption('dash-granularity', '按天')
    await waitFor(() => cap.where('GET', '/gatex/admin/dashboard/latency-trend').length === 2)
    await flushPromises()
    expect(counts()).toEqual([1, 1, 1, 2])
    expect(ops('error-summary')[1].params).toMatchObject({ granularity: 'day' })
    // the model: the summary, the ranking and the error summary are read again, upstream's ops panels are not
    const before = cap.where('GET', '/gatex/admin/dashboard/users-ranking').length
    const model = $$('[data-test=dash-model-link]')[0].textContent!.trim()
    await pickOption('dash-model', model)
    await waitFor(() => cap.where('GET', '/gatex/admin/dashboard/users-ranking').length === before + 1)
    await flushPromises()
    expect(counts()).toEqual([1, 1, 1, 3])
    expect(ops('error-summary')[2].params).toMatchObject({ granularity: 'day', model })
    // the refresh
    click($('[data-test=dash-refresh]'))
    await waitFor(() => ops('dashboard/snapshot-v2').length === 2)
    await flushPromises()
    expect(counts()).toEqual([2, 2, 2, 4])
  })

  it('a rolling window refreshed moves to now and reads the panels again, once each', async () => {
    await mount()
    const first = ops('dashboard/snapshot-v2')[0].params
    await new Promise((r) => setTimeout(r, 20))
    click($('[data-test=dash-refresh]'))
    await waitFor(() => ops('dashboard/snapshot-v2').length === 2)
    await flushPromises()
    for (const name of OPS_READS) expect(ops(name), name).toHaveLength(2)
    const second = ops('dashboard/snapshot-v2')[1].params
    // (a rolling window is cut to the minute: it moves by whole minutes, never back)
    expect(Date.parse(String(second.end_time))).toBeGreaterThanOrEqual(Date.parse(String(first.end_time)))
    expect(Math.abs(Date.now() - Date.parse(String(second.end_time)))).toBeLessThan(60_000)
    expect(Date.parse(String(second.end_time)) - Date.parse(String(second.start_time))).toBe(DAY)
  })

  it('a quick change of window: the answer of the first is dropped, the second one is what shows', async () => {
    cap = captureRequests()
    // the window of the page: 06:00 to 06:00 (its first bucket is labelled 11-20 06:00); its snapshot is slow
    await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, '/platform/dashboard?start=2026-11-20T06:00&end=2026-11-21T06:00&granularity=hour', async () => {
      setMockFault({ method: 'GET', path: '/admin/ops/dashboard/snapshot-v2', delayMs: 600, times: 1 })
    })
    await waitFor(() => ops('dashboard/snapshot-v2').length === 1)
    click($('[data-test=dash-presets] [data-value=yesterday]'))
    await waitFor(() => ops('dashboard/snapshot-v2').length === 2)
    await ready()
    await new Promise((r) => setTimeout(r, 700))
    await flushPromises()
    const first = () => $('[data-test=ops-throughput-trend] [data-test=chart-hover]')!.getAttribute('title')!
    expect(first()).toMatch(/\d\d-\d\d 00:00/)
    expect(first()).not.toContain('11-20 06:00')
    // the second read is asked for yesterday, whatever the first was
    expect(Date.parse(String(ops('dashboard/snapshot-v2')[1].params.end_time)) - Date.parse(String(ops('dashboard/snapshot-v2')[1].params.start_time))).toBe(DAY)
  })

  it('opsWindow: a window as it is, or its last 30 days', () => {
    const zone = getZone()
    const at = (d: number, h = 0) => new Date(wallToMs(2026, 11, d, h, 0, zone))
    expect(opsWindow({ start: at(1), end: at(21) }).start.getTime()).toBe(at(1).getTime())
    const long = opsWindow({ start: new Date(wallToMs(2026, 9, 1, 0, 0, zone)), end: at(21) })
    expect(long.end.getTime()).toBe(at(21).getTime())
    expect(long.end.getTime() - long.start.getTime()).toBe(30 * DAY)
  })

  it('the axis labels are the server\'s wall clock, whatever the browser\'s', () => {
    setServerZone('Asia/Shanghai')
    expect(zonedBucketLabel('2026-11-20T16:30:00Z', false)).toBe('00:30')
    expect(zonedBucketLabel('2026-11-20T16:30:00Z', true)).toBe('11-21 00:30')
  })
})

describe('仪表盘 · 运维面板: each panel on its own', () => {
  const boom = (path: string) => setMockFault({ method: 'GET', path, status: 500, body: { code: 500, message: 'boom' }, times: 1 })

  it('the latency fails: its box says so and retries; the rest of the page is whole', async () => {
    await mount('/platform/dashboard?range=24h',() => boom('/admin/ops/dashboard/latency-histogram'))
    expect($('[data-test=ops-latency-error]')).toBeTruthy()
    expect($('[data-test=ops-throughput-trend] [data-test=chart-multi]')).toBeTruthy()
    expect($$('[data-test=dash-alert]').length).toBeGreaterThan(0)
    expect(buckets().length).toBeGreaterThan(0)
    expect($('[data-test=dash-users-table]')).toBeTruthy()
    click($('[data-test=ops-latency-error] button'))
    await waitFor(() => !$('[data-test=ops-latency-error]'))
    expect(ops('dashboard/latency-histogram')).toHaveLength(2)
    // only the latency asked again
    expect(ops('dashboard/snapshot-v2')).toHaveLength(1)
    expect(ops('alert-events')).toHaveLength(1)
  })

  it('the alerts fail: only the alert table is an error, and its retry reads it again', async () => {
    await mount('/platform/dashboard?range=24h',() => boom('/admin/ops/alert-events'))
    expect($('[data-test=dash-alerts-error]')).toBeTruthy()
    expect($('[data-test=ops-latency] [data-test=chart-bar]')).toBeTruthy()
    click($('[data-test=dash-alerts-error] button'))
    await waitFor(() => $$('[data-test=dash-alert]').length > 0)
    expect(ops('alert-events')).toHaveLength(2)
  })

  it('the errors fail: the distribution is an error, the trends are not', async () => {
    await mount('/platform/dashboard?range=24h',() => boom(ERROR_SUMMARY))
    expect($('[data-test=ops-dist-error]')).toBeTruthy()
    expect($('[data-test=ops-error-trend-error]')).toBeNull()
    click($('[data-test=ops-dist-error] button'))
    await waitFor(() => buckets().length > 0)
  })

  it('the snapshot fails: the two trends (one read) are errors, each with its retry; the other three are whole', async () => {
    await mount('/platform/dashboard?range=24h',() => boom('/admin/ops/dashboard/snapshot-v2'))
    expect($('[data-test=ops-snapshot-error]')).toBeTruthy()
    expect($('[data-test=ops-error-trend-error]')).toBeTruthy()
    expect($$('[data-test=dash-alert]').length).toBeGreaterThan(0)
    click($('[data-test=ops-error-trend-error] button'))
    await waitFor(() => !$('[data-test=ops-snapshot-error]') && !$('[data-test=ops-error-trend-error]'))
    expect(ops('dashboard/snapshot-v2')).toHaveLength(2)
  })

  it('the rule names failing to load does not fail the alert table: a row names its rule `#id`', async () => {
    await mount('/platform/dashboard?range=24h',() => boom('/admin/ops/alert-rules'))
    expect($('[data-test=dash-alerts-error]')).toBeNull()
    expect($$('[data-test=dash-alert]')[0].textContent).toContain('#1')
  })

  it('ops monitoring switched off: no panels and no ops read; the rest of the dashboard is there', async () => {
    await mount('/platform/dashboard?range=24h',() => setMockFlags({ ops_monitoring_enabled: false }))
    expect($('[data-test=dash-ops]')).toBeNull()
    for (const name of OPS_READS) expect(ops(name), name).toHaveLength(0)
    expect($('[data-test=dash-users-table]')).toBeTruthy()
  })

  it('the switch answers 404 OPS_DISABLED although the flags said on: the block closes', async () => {
    await mount('/platform/dashboard?range=24h',() => {
      for (const path of ['/admin/ops/dashboard/snapshot-v2', '/admin/ops/dashboard/latency-histogram', '/admin/ops/alert-events']) setMockFault({ method: 'GET', path, status: 404, body: { code: 404, message: 'off', reason: 'OPS_DISABLED' }, times: 1 })
    })
    await waitFor(() => !$('[data-test=dash-ops]'))
    expect($('[data-test=dash-users-table]')).toBeTruthy()
  })
})

describe('仪表盘 · 运维面板: the platform tab only', () => {
  it('the team dashboard has none and reads none', async () => {
    cap = captureRequests()
    await mountView(TeamDashboardView, '/team/dashboard', 'alice@gatex.dev', 0, '/team/dashboard', async () => {})
    await waitFor(() => !!$('[data-test=team-dash-refresh], [data-test=dash-refresh], [data-test=my-refresh]') || document.body.textContent!.length > 200)
    await flushPromises()
    expect($('[data-test=dash-ops]')).toBeNull()
    expect($('[data-test=ops-latency]')).toBeNull()
    expect($('[data-test=dash-alerts]')).toBeNull()
    expect(cap.calls.some((c) => c.url.includes('/admin/ops/'))).toBe(false)
  })

  it('the member workspace has none and reads none', async () => {
    cap = captureRequests()
    await mountView(DashboardView, '/dashboard', 'alice@gatex.dev', 0, '/dashboard', async () => {})
    await waitFor(() => !!$('[data-test=my-refresh]') && !$('[data-test=my-refresh]')!.hasAttribute('aria-busy'))
    await flushPromises()
    expect($('[data-test=dash-ops]')).toBeNull()
    expect($('[data-test=ops-latency]')).toBeNull()
    expect(cap.calls.some((c) => c.url.includes('/admin/ops/'))).toBe(false)
  })
})

// The server is in a zone that is NOT the browser's.
const SERVER = ['Asia/Kolkata', 'Asia/Kathmandu'].find((z) => offsetAt(Date.now(), z) !== offsetAt(Date.now(), browserZone()))!

describe('仪表盘 · 运维面板: the server\'s zone', () => {
  it('the window, the axis labels and the alert times are the server\'s wall clock, not the browser\'s', async () => {
    await mount('/platform/dashboard?start=2026-11-21T00:00&end=2026-11-22T00:00&granularity=hour', () => {
      setMockServerTimezone(SERVER)
      mockFireAlert({ title: 'zone alert', fired_at: new Date(wallToMs(2026, 11, 21, 9, 30, SERVER)).toISOString() })
    })
    const p = ops('dashboard/snapshot-v2')[0].params
    expect(p.start_time).toBe(new Date(wallToMs(2026, 11, 21, 0, 0, SERVER)).toISOString())
    // the mock spreads its buckets over the window asked: the first one is the window's start
    expect($('[data-test=ops-throughput-trend] [data-test=chart-hover]')!.getAttribute('title')).toMatch(/^11-21 00:00/)
    expect($('[data-test=ops-error-trend] [data-test=chart-hover]')!.getAttribute('title')).toMatch(/^11-21 00:00/)
    const row = $$('[data-test=dash-alert]').find((r) => r.textContent!.includes('zone alert'))!
    // to the second, like every record time
    expect(row.querySelector('td')!.textContent!.trim()).toBe('2026-11-21 09:30:00')
  })

  it('the day columns are the days of the server', async () => {
    await mount('/platform/dashboard?range=24h&granularity=day', () => setMockServerTimezone(SERVER))
    expect(bucketTitles().map((t) => t.slice(0, 10))).toContain(dayText(Date.now() - 3 * 60_000, SERVER))
  })

  it('the hour columns and the trends are the hours of the server', async () => {
    await mount('/platform/dashboard?start=2026-11-21T00:00&end=2026-11-22T00:00&granularity=hour', () => setMockServerTimezone(SERVER))
    expect(bucketTitles()[0]).toMatch(/^2026-11-21 00:00: /)
    expect(axisOf('ops-throughput-trend')[0]).toBe('11-21 00:00')
    expect(axisOf('ops-throughput-trend')).toHaveLength(24)
  })

  it('the chart says its numbers to a reader that does not see it', async () => {
    await mount()
    const label = $('[data-test=ops-error-chart]')!.getAttribute('aria-label')!
    expect(label).toContain('错误趋势（按类别）')
    expect(label).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:00: [\d,]+ 上游错误: \d/)
  })
})

describe('仪表盘 · 运维面板: while the page is open', () => {
  it('the switch turned on: the block appears and reads (it does not stay a skeleton)', async () => {
    await mount('/platform/dashboard?range=24h',() => setMockFlags({ ops_monitoring_enabled: false }))
    expect($('[data-test=dash-ops]')).toBeNull()
    setMockFlags({ ops_monitoring_enabled: true })
    await useFeaturesStore().refreshAdmin()
    await waitFor(() => $$('[data-test=dash-alert]').length > 0 && buckets().length > 0)
    for (const name of OPS_READS) expect(ops(name), name).toHaveLength(1)
  })

  it('refused by the endpoints, then turned on: the block comes back and reads', async () => {
    await mount('/platform/dashboard?range=24h',() => {
      for (const path of ['/admin/ops/dashboard/snapshot-v2', '/admin/ops/dashboard/latency-histogram', '/admin/ops/alert-events']) setMockFault({ method: 'GET', path, status: 404, body: { code: 404, message: 'off', reason: 'OPS_DISABLED' }, times: 1 })
      setMockFlags({ ops_monitoring_enabled: false })
    })
    // (flag off from the start: nothing was asked at all)
    expect($('[data-test=dash-ops]')).toBeNull()
    setMockFlags({ ops_monitoring_enabled: true })
    await useFeaturesStore().refreshAdmin()
    await waitFor(() => !!$('[data-test=dash-ops]'))
  })

  it('gone before the settings answered: nothing is read afterwards', async () => {
    cap = captureRequests()
    const r = await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, '/platform/dashboard', async () => {
      setMockFault({ method: 'GET', path: '/admin/settings', delayMs: 400, times: 1 })
    })
    await waitFor(() => cap.where('GET', '/admin/settings').length >= 1)
    r.w.unmount()
    await new Promise((res) => setTimeout(res, 700))
    for (const name of OPS_READS) expect(ops(name), name).toHaveLength(0)
  })
})

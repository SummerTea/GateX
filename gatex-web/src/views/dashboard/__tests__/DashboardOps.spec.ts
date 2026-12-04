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
import { setMockProviderErrors } from '@/api/mock/providersData'
import { opsWindow, zonedBucketLabel } from '../dashboardOps'
import DashboardView from '../DashboardView.vue'
import PlatformDashboardView from '../PlatformDashboardView.vue'
import TeamDashboardView from '../../team/TeamDashboardView.vue'
import { $, $$, captureRequests, click, mountView, pickOption, spyConsole, waitFor } from '../../team/__tests__/helpers'
import { onWall } from './wallParams'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

/** The reads of the block: upstream's ops reads, and `error-days` (GateX's own, of the dashboard's window). */
// (GateX's error-days read names its window in RFC 3339 with the zone's offset: on the wall clock here)
const ops = (name: string) => (name === 'error-days' ? cap.where('GET', '/gatex/admin/dashboard/error-days').map(onWall) : cap.where('GET', `/admin/ops/${name}`))
const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const HOUR = 3600_000
const DAY = 24 * HOUR
const UPSTREAM_READS = ['dashboard/snapshot-v2', 'dashboard/latency-histogram', 'alert-events']
const OPS_READS = [...UPSTREAM_READS, 'error-days']
const ERROR_DAYS = '/gatex/admin/dashboard/error-days'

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
  it('five panels under Top 10, in AIStack\'s order', async () => {
    await mount()
    const dom = (sel: string) => $(sel)!
    for (const sel of ['[data-test=ops-throughput-trend]', '[data-test=ops-error-trend]', '[data-test=ops-latency]', '[data-test=dash-error-days]', '[data-test=dash-alerts]']) expect($(sel), sel).toBeTruthy()
    const after = (a: string, b: string) => !!(dom(a).compareDocumentPosition(dom(b)) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(after('[data-test=dash-users]', '[data-test=ops-throughput-trend]')).toBe(true)
    expect(after('[data-test=ops-throughput-trend]', '[data-test=ops-error-trend]')).toBe(true)
    expect(after('[data-test=ops-error-trend]', '[data-test=ops-latency]')).toBe(true)
    expect(after('[data-test=ops-latency]', '[data-test=dash-error-days]')).toBe(true)
    expect(after('[data-test=dash-error-days]', '[data-test=dash-alerts]')).toBe(true)
    expect(text('[data-test=ops-throughput-trend]')).toContain('实时吞吐')
    expect(text('[data-test=ops-error-trend]')).toContain('错误趋势')
    expect(text('[data-test=ops-latency]')).toContain('延迟分布')
    expect(text('[data-test=dash-error-days]')).toContain('错误分布')
    expect(text('[data-test=dash-alerts]')).toContain('告警事件')
    // the dashboard has no platform / group filter: the trends carry no chips
    expect($$('[data-test=ops-chip]')).toHaveLength(0)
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

  it('the error distribution: a column a day, the status codes as the legend', async () => {
    await mount()
    // the rolling 24 hours touch two days
    expect($$('[data-test=dash-error-day]')).toHaveLength(2)
    const legend = text('[data-test=dash-error-days-legend]')
    for (const code of ['502', '429', '500', '401']) expect(legend).toContain(code)
    const titles = $$('[data-test=dash-error-day]').map((c) => c.getAttribute('title') ?? '')
    expect(titles[0]).toMatch(/^\d{4}-\d{2}-\d{2}\n502: \d/)
  })

  it('the day columns are the server\'s own days and counts, not a split made here', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day')
    expect(ops('error-days')).toHaveLength(1)
    expect(ops('error-days')[0].params).toMatchObject({ start_time: '2026-11-20T00:00', end_time: '2026-11-23T00:00' })
    expect(typeof ops('error-days')[0].params.timezone).toBe('string')
    // the three days the mock answers: 502 counts (i * 3 + 5) % 7 + 2 = 7, 3, 6
    const cols = $$('[data-test=dash-error-day]').map((c) => c.getAttribute('title')!)
    expect(cols).toHaveLength(3)
    expect(cols[0]).toContain('2026-11-20')
    expect(cols.map((c) => Number(/502: (\d+)/.exec(c)![1]))).toEqual([7, 3, 6])
    // no request-errors list is read any more
    expect(ops('request-errors')).toHaveLength(0)
  })

  it('errors unavailable: a dash with the reason, never "no errors"; the other panels are as they are', async () => {
    await mount('/platform/dashboard?range=24h',() => setMockProviderErrors({ available: false, reason: 'ops_disabled' }))
    const box = $('[data-test=dash-error-days-unavailable]')!
    expect(box.textContent!.trim()).toBe('—')
    expect(box.getAttribute('title')).toContain('运维监控未开启')
    expect($('[data-test=dash-error-days-empty]')).toBeNull()
    expect($$('[data-test=dash-alert]').length).toBeGreaterThan(0)
  })

  it('the error days fail: only that panel is an error, and its retry reads it again', async () => {
    await mount('/platform/dashboard?range=24h',() => setMockFault({ method: 'GET', path: ERROR_DAYS, status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=dash-error-days-error]')).toBeTruthy()
    expect($('[data-test=ops-latency] [data-test=chart-bar]')).toBeTruthy()
    click($('[data-test=dash-error-days-error] button'))
    await waitFor(() => $$('[data-test=dash-error-day]').length > 0)
    expect(ops('error-days')).toHaveLength(2)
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
    // the errors by day are GateX's read: the window as the dashboard's other GateX reads take it
    expect(ops('error-days')).toHaveLength(1)
    expect(ops('error-days')[0].params).toMatchObject({ start_time: '2026-11-20T00:00', end_time: '2026-11-21T00:00' })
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

  it('the granularity and the model do not read the panels again; a refresh of a fixed window does', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour')
    const counts = () => OPS_READS.map((n) => ops(n).length)
    expect(counts()).toEqual([1, 1, 1, 1])
    // the granularity: the trends of the dashboard are read again, the ops panels are not
    await pickOption('dash-granularity', '按天')
    await waitFor(() => cap.where('GET', '/gatex/admin/dashboard/latency-trend').length === 2)
    await flushPromises()
    expect(counts()).toEqual([1, 1, 1, 1])
    // the model: the summary and the ranking are read again, the ops panels are not
    const before = cap.where('GET', '/gatex/admin/dashboard/users-ranking').length
    await pickOption('dash-model', $$('[data-test=dash-model-link]')[0].textContent!.trim())
    await waitFor(() => cap.where('GET', '/gatex/admin/dashboard/users-ranking').length === before + 1)
    await flushPromises()
    expect(counts()).toEqual([1, 1, 1, 1])
    // the refresh
    click($('[data-test=dash-refresh]'))
    await waitFor(() => ops('dashboard/snapshot-v2').length === 2)
    await flushPromises()
    expect(counts()).toEqual([2, 2, 2, 2])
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
    expect($$('[data-test=dash-error-day]').length).toBeGreaterThan(0)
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
    await mount('/platform/dashboard?range=24h',() => boom(ERROR_DAYS))
    expect($('[data-test=dash-error-days-error]')).toBeTruthy()
    expect($('[data-test=ops-error-trend-error]')).toBeNull()
    click($('[data-test=dash-error-days-error] button'))
    await waitFor(() => $$('[data-test=dash-error-day]').length > 0)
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
    await mount('/platform/dashboard?range=24h',() => setMockServerTimezone(SERVER))
    const titles = $$('[data-test=dash-error-day]').map((c) => c.getAttribute('title')!.split('\n')[0])
    expect(titles).toContain(dayText(Date.now() - 3 * 60_000, SERVER))
  })

  it('the chart says its numbers to a reader that does not see it', async () => {
    await mount()
    const label = $('[data-test=dash-error-chart]')!.getAttribute('aria-label')!
    expect(label).toContain('错误分布')
    expect(label).toMatch(/\d{4}-\d{2}-\d{2} 502: \d/)
  })
})

describe('仪表盘 · 运维面板: while the page is open', () => {
  it('the switch turned on: the block appears and reads (it does not stay a skeleton)', async () => {
    await mount('/platform/dashboard?range=24h',() => setMockFlags({ ops_monitoring_enabled: false }))
    expect($('[data-test=dash-ops]')).toBeNull()
    setMockFlags({ ops_monitoring_enabled: true })
    await useFeaturesStore().refreshAdmin()
    await waitFor(() => $$('[data-test=dash-alert]').length > 0 && !!$('[data-test=dash-error-days]'))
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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import { setMockFlags } from '@/api/mock/adminData'
import { getZone } from '@/utils/serverZone'
import { wallToMs } from '@/utils/zoned'
import { errorsByDay, opsWindow, windowDays } from '../dashboardOps'
import DashboardView from '../DashboardView.vue'
import PlatformDashboardView from '../PlatformDashboardView.vue'
import TeamDashboardView from '../../team/TeamDashboardView.vue'
import { $, $$, captureRequests, click, mountView, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const ops = (name: string) => cap.where('GET', `/admin/ops/${name}`)
const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const HOUR = 3600_000
const DAY = 24 * HOUR
const OPS_READS = ['dashboard/snapshot-v2', 'dashboard/latency-histogram', 'request-errors', 'alert-events']

/** The dashboard has answered: its own blocks and the ops panels are no longer reading. */
const ready = async () => {
  await waitFor(() => !!$('[data-test=dash-users-table], [data-test=dash-users-empty], [data-test=dash-users-error]') && !$('[data-test=dash-ops] .animate-pulse') && !!$('[data-test=dash-refresh]') && !$('[data-test=dash-refresh]')!.hasAttribute('aria-busy'))
  await flushPromises()
}

async function mount(url = '/platform/dashboard', setup?: () => void) {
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
    expect($$('[data-test=dash-error-day]').length).toBeGreaterThanOrEqual(1)
    const legend = text('[data-test=dash-error-days-legend]')
    for (const code of ['502', '429', '500']) expect(legend).toContain(code)
    const titles = $$('[data-test=dash-error-day]').map((c) => c.getAttribute('title') ?? '').join('\n')
    // (the last day's errors may fall on two days when the test runs just after midnight: add them up)
    const sum = (code: string) => [...titles.matchAll(new RegExp(`${code}: (\\d+)`, 'g'))].reduce((s, m) => s + Number(m[1]), 0)
    expect([sum('502'), sum('429'), sum('500')]).toEqual([3, 2, 1])
  })
})

describe('仪表盘 · 运维面板: the window', () => {
  it('every read takes the dashboard\'s window as an explicit start and end, never a preset', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour')
    const zone = getZone()
    const start = new Date(wallToMs(2026, 11, 20, 0, 0, zone)).toISOString()
    const end = new Date(wallToMs(2026, 11, 21, 0, 0, zone)).toISOString()
    for (const name of OPS_READS) {
      expect(ops(name), name).toHaveLength(1)
      expect(ops(name)[0].params, name).toMatchObject({ start_time: start, end_time: end })
      expect(ops(name)[0].params.time_range, name).toBeUndefined()
    }
    // the lists take what they always take
    expect(ops('request-errors')[0].params).toMatchObject({ view: 'all', page: 1, page_size: 500 })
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

  it('refresh with a fixed window reads the panels again; the granularity and the model do not', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour')
    click($('[data-test=dash-refresh]'))
    await waitFor(() => ops('dashboard/snapshot-v2').length === 2)
    await flushPromises()
    for (const name of OPS_READS) expect(ops(name), name).toHaveLength(2)
  })

  it('opsWindow and windowDays: a window and the days it touches (server zone)', () => {
    const zone = getZone()
    const at = (d: number, h = 0) => new Date(wallToMs(2026, 11, d, h, 0, zone))
    expect(opsWindow({ start: at(20), end: at(21) }).clamped).toBe(false)
    expect(opsWindow({ start: at(1), end: at(21) }).clamped).toBe(false)
    expect(windowDays({ start: at(20), end: at(21) })).toEqual(['2026-11-20'])
    expect(windowDays({ start: at(20, 12), end: at(22, 6) })).toEqual(['2026-11-20', '2026-11-21', '2026-11-22'])
    const long = opsWindow({ start: new Date(wallToMs(2026, 9, 1, 0, 0, zone)), end: at(21) })
    expect(long.clamped).toBe(true)
    expect(long.end.getTime() - long.start.getTime()).toBe(30 * DAY)
  })

  it('errorsByDay: the five most frequent codes by name, the rest together, other days empty', () => {
    const zone = getZone()
    const row = (code: number, d: number) => ({ id: d * 100 + code, created_at: new Date(wallToMs(2026, 11, d, 12, 0, zone)).toISOString(), status_code: code }) as never
    const rows = [row(502, 20), row(502, 20), row(429, 20), row(500, 21), row(400, 21), row(401, 21), row(403, 21), row(404, 21), row(418, 21)]
    const { codes, columns } = errorsByDay(rows, ['2026-11-20', '2026-11-21', '2026-11-22'])
    expect(codes).toHaveLength(6)
    expect(codes[0]).toBe('502')
    expect(codes.at(-1)).toBe('other')
    expect(columns.map((c) => c.total)).toEqual([3, 6, 0])
    expect(columns[1].parts.find((p) => p.code === 'other')!.count).toBe(2)
  })
})

describe('仪表盘 · 运维面板: each panel on its own', () => {
  const boom = (path: string) => setMockFault({ method: 'GET', path, status: 500, body: { code: 500, message: 'boom' }, times: 1 })

  it('the latency fails: its box says so and retries; the rest of the page is whole', async () => {
    await mount('/platform/dashboard', () => boom('/admin/ops/dashboard/latency-histogram'))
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
    await mount('/platform/dashboard', () => boom('/admin/ops/alert-events'))
    expect($('[data-test=dash-alerts-error]')).toBeTruthy()
    expect($('[data-test=ops-latency] [data-test=chart-bar]')).toBeTruthy()
    click($('[data-test=dash-alerts-error] button'))
    await waitFor(() => $$('[data-test=dash-alert]').length > 0)
    expect(ops('alert-events')).toHaveLength(2)
  })

  it('the errors fail: the distribution is an error, the trends are not', async () => {
    await mount('/platform/dashboard', () => boom('/admin/ops/request-errors'))
    expect($('[data-test=dash-error-days-error]')).toBeTruthy()
    expect($('[data-test=ops-error-trend-error]')).toBeNull()
    click($('[data-test=dash-error-days-error] button'))
    await waitFor(() => $$('[data-test=dash-error-day]').length > 0)
  })

  it('the snapshot fails: the two trends (one read) are errors, each with its retry; the other three are whole', async () => {
    await mount('/platform/dashboard', () => boom('/admin/ops/dashboard/snapshot-v2'))
    expect($('[data-test=ops-snapshot-error]')).toBeTruthy()
    expect($('[data-test=ops-error-trend-error]')).toBeTruthy()
    expect($$('[data-test=dash-alert]').length).toBeGreaterThan(0)
    click($('[data-test=ops-error-trend-error] button'))
    await waitFor(() => !$('[data-test=ops-snapshot-error]') && !$('[data-test=ops-error-trend-error]'))
    expect(ops('dashboard/snapshot-v2')).toHaveLength(2)
  })

  it('the rule names failing to load does not fail the alert table: a row names its rule `#id`', async () => {
    await mount('/platform/dashboard', () => boom('/admin/ops/alert-rules'))
    expect($('[data-test=dash-alerts-error]')).toBeNull()
    expect($$('[data-test=dash-alert]')[0].textContent).toContain('#1')
  })

  it('ops monitoring switched off: no panels and no ops read; the rest of the dashboard is there', async () => {
    await mount('/platform/dashboard', () => setMockFlags({ ops_monitoring_enabled: false }))
    expect($('[data-test=dash-ops]')).toBeNull()
    for (const name of OPS_READS) expect(ops(name), name).toHaveLength(0)
    expect($('[data-test=dash-users-table]')).toBeTruthy()
  })

  it('the switch answers 404 OPS_DISABLED although the flags said on: the block closes', async () => {
    await mount('/platform/dashboard', () => {
      for (const path of ['/admin/ops/dashboard/snapshot-v2', '/admin/ops/dashboard/latency-histogram', '/admin/ops/request-errors', '/admin/ops/alert-events']) setMockFault({ method: 'GET', path, status: 404, body: { code: 404, message: 'off', reason: 'OPS_DISABLED' }, times: 1 })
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

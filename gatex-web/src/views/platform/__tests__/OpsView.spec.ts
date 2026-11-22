import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import { setMockFlags } from '@/api/mock/adminData'
import OpsView from '../OpsView.vue'
import { $, $$, btn, captureRequests, click, mountView, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>
let hidden = false

const ops = (name: string) => cap.where('GET', `/admin/ops/${name}`)
const PANELS = ['dashboard/snapshot-v2', 'dashboard/latency-histogram', 'dashboard/error-distribution', 'alert-events']
const distRows = () => $$('[data-test=ops-error-dist] tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse'))
const drawerRows = () => $$('[data-test=ops-errors-drawer] tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse') && !r.querySelector('[data-test^=list-]'))
const setHidden = (v: boolean) => {
  hidden = v
  document.dispatchEvent(new Event('visibilitychange'))
}

async function mount(setup?: () => void, wait = true) {
  cap = captureRequests()
  const r = await mountView(OpsView, '/platform/ops', 'admin@gatex.dev', 0, '/platform/ops', async () => setup?.())
  if (wait) {
    await waitFor(() => PANELS.every((p) => ops(p).length > 0) && distRows().length > 0 && $$('[data-test=ops-alert]').length > 0)
    await flushPromises()
  }
  return r
}

beforeEach(() => {
  con = spyConsole()
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
})
afterEach(() => {
  vi.useRealTimers()
  cap?.stop()
  con.restore()
  cleanup()
})

describe('OpsView: the five panels and their requests', () => {
  it('reads realtime traffic, the snapshot, latency, error distribution (window 1h) and the alert events', async () => {
    await mount()
    expect(ops('realtime-traffic')[0].params).toMatchObject({ window: '1min' })
    for (const p of PANELS.slice(0, 3)) expect(ops(p)[0].params).toMatchObject({ time_range: '1h' })
    expect(ops('alert-events')[0].params).toMatchObject({ limit: 20 })
    for (const p of ['realtime-traffic', ...PANELS]) expect(ops(p)).toHaveLength(1)

    expect($('[data-test=ops-rate-qps]')!.textContent).toBe('1.5')
    expect($('[data-test=ops-rate-qpsPeak]')!.textContent).toBe('4.25')
    expect($('[data-test=ops-rate-tps]')!.textContent).toBe('5,200')
    expect($('[data-test=ops-error-summary]')!.textContent).toBe('请求 1,200 · 错误 9 · 错误率 0.75%')
    expect($('[data-test=ops-percentiles]')!.textContent).toContain('P50')
    expect($('[data-test=ops-percentiles]')!.textContent).toContain('P99')
    expect(distRows().map((r) => [...r.querySelectorAll('td')].slice(0, 3).map((c) => c.textContent!.trim()))).toEqual([
      ['502', '3', '50%'],
      ['429', '2', '33.3%'],
      ['500', '1', '16.7%']
    ])
    expect($$('[data-test=ops-alert]').map((a) => [...a.children].slice(0, 3).map((c) => c.textContent!.trim()))).toEqual([
      ['严重', '错误率过高', '告警中'],
      ['警告', 'P99 延迟升高', '已恢复']
    ])
    expect($('[data-test=ops-console-link]')!.getAttribute('href')).toBe('/console/admin/ops')
    expect($('[data-test=ops-console-link]')!.textContent!.trim()).toBe('高级运维')
  })

  it('another window asks the three windowed panels again with it, not the alerts', async () => {
    await mount()
    click($('[data-test=ops-range] [data-value="6h"]'))
    await waitFor(() => PANELS.slice(0, 3).every((p) => ops(p).length === 2))
    for (const p of PANELS.slice(0, 3)) expect(ops(p)[1].params).toMatchObject({ time_range: '6h' })
    await flushPromises()
    expect(ops('alert-events')).toHaveLength(1)
  })

  it('查看请求 opens the failed requests of that status code; 全部错误请求 sends no status filter', async () => {
    await mount()
    click(distRows()[0].querySelector('[data-test=ops-dist-open]'))
    await waitFor(() => drawerRows().length === 3)
    expect(ops('request-errors')[0].params).toMatchObject({ time_range: '1h', status_codes: '502', page: 1, page_size: 20 })
    expect(drawerRows().every((r) => r.textContent!.includes('502'))).toBe(true)
    expect(drawerRows()[0].textContent).toContain('upstream answered an error')

    click($('[data-test=ops-all-errors]'))
    await waitFor(() => drawerRows().length === 6)
    expect(ops('request-errors')[1].params.status_codes).toBeUndefined()
    expect(ops('request-errors')[1].params).toMatchObject({ time_range: '1h', page: 1 })
  })
})

describe('OpsView: ops monitoring is switched off', () => {
  it('by the admin settings: the empty state with the console settings link, and no ops request', async () => {
    await mount(() => setMockFlags({ ops_monitoring_enabled: false }), false)
    await waitFor(() => !!$('[data-test=ops-disabled]'))
    await flushPromises()
    expect($('[data-test=ops-disabled]')!.textContent).toContain('运维监控未开启')
    expect($('[data-test=ops-settings-link]')!.getAttribute('href')).toBe('/console/admin/settings')
    expect(cap.where('GET', '/admin/ops/')).toHaveLength(0)
    expect($('[data-test=ops-range]')).toBeNull()
    // the console's ops page redirects away while the switch is off
    expect($('[data-test=ops-console-link]')).toBeNull()
  })

  it('by the endpoints\' own 404 OPS_DISABLED when the settings could not say', async () => {
    await mount(() => {
      setMockFlags({ ops_monitoring_enabled: false })
      setMockFault({ method: 'GET', path: '/admin/settings', status: 500, body: { code: 500, message: 'x' }, times: 1 })
    }, false)
    await waitFor(() => !!$('[data-test=ops-disabled]'))
    expect(ops('realtime-traffic').length).toBeGreaterThan(0)
    expect($('[data-test=ops-throughput]')).toBeNull()
  })
})

describe('OpsView: failures and incomplete answers', () => {
  it('a panel that fails shows its own error and retry; the others are there', async () => {
    await mount(() => setMockFault({ method: 'GET', path: '/admin/ops/dashboard/latency-histogram', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    await waitFor(() => !!$('[data-test=ops-latency-error]'))
    expect(distRows()).toHaveLength(3)
    click(btn('重试', $('[data-test=ops-latency-error]')!))
    await waitFor(() => !$('[data-test=ops-latency-error]') && ops('dashboard/latency-histogram').length === 2)
  })

  it('answers with fields missing render as zeros and dashes, never NaN or undefined', async () => {
    const body = (data: unknown) => ({ code: 0, message: 'success', data })
    cap = captureRequests()
    await mountView(OpsView, '/platform/ops', 'admin@gatex.dev', 0, '/platform/ops', async () => {
      setMockFault({ method: 'GET', path: '/admin/ops/realtime-traffic', body: body({ enabled: false, summary: null }) })
      setMockFault({ method: 'GET', path: '/admin/ops/dashboard/snapshot-v2', body: body({ generated_at: '', overview: {}, throughput_trend: { points: null }, error_trend: {} }) })
      setMockFault({ method: 'GET', path: '/admin/ops/dashboard/latency-histogram', body: body({ buckets: null }) })
      setMockFault({ method: 'GET', path: '/admin/ops/dashboard/error-distribution', body: body({ items: null }) })
      setMockFault({ method: 'GET', path: '/admin/ops/alert-events', body: body(null) })
    })
    await waitFor(() => !!$('[data-test=ops-alerts-empty]') && !!$('[data-test=ops-error-summary]'))
    await flushPromises()
    const text = document.body.textContent!
    expect(text).not.toMatch(/NaN|undefined|null/)
    expect($('[data-test=ops-rate-qps]')!.textContent).toBe('0')
    expect($('[data-test=ops-error-summary]')!.textContent).toBe('请求 0 · 错误 0 · 错误率 0%')
    expect($('[data-test=ops-percentiles]')).toBeNull()
    expect($('[data-test=ops-error-dist]')!.textContent).toContain('该时间窗口内没有错误请求')
    expect($$('[data-test$=-error]')).toHaveLength(0)
  })
})

describe('OpsView: a refresh that fails, and a switch that comes back on', () => {
  it('the panel keeps its data and says from when it is; the other panels and the header are not touched', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await mount()
    const headerBefore = $('[data-test=ops-updated]')!.textContent
    expect(headerBefore).toMatch(/更新于 \d{2}:\d{2}:\d{2}/)
    expect($$('[data-test^=ops-stale-]')).toHaveLength(0)
    setMockFault({ method: 'GET', path: '/admin/ops/dashboard/latency-histogram', status: 500, body: { code: 500, message: 'boom' } })
    await waitFor(() => {
      vi.advanceTimersByTime(15000)
      return !!$('[data-test=ops-stale-latency]')
    })
    expect($('[data-test=ops-stale-latency]')!.textContent).toMatch(/^更新失败，显示的是 \d{2}:\d{2} 的数据$/)
    // the data it had is still drawn, and there is no error box in its place
    expect($('[data-test=ops-latency-error]')).toBeNull()
    expect($$('[data-test=ops-latency] [data-test=chart-bar-item]').length).toBeGreaterThan(0)
    expect($$('[data-test^=ops-stale-]').map((e) => e.getAttribute('data-test'))).toEqual(['ops-stale-latency'])
    expect(distRows()).toHaveLength(3)
  })

  it('the header time is the last moment ALL panels were fresh: absent while one has never loaded, set once it has', async () => {
    await mount(() => setMockFault({ method: 'GET', path: '/admin/ops/dashboard/latency-histogram', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    await waitFor(() => !!$('[data-test=ops-latency-error]'))
    await flushPromises()
    expect(distRows()).toHaveLength(3)
    expect($('[data-test=ops-updated]')).toBeNull()
    click(btn('重试', $('[data-test=ops-latency-error]')!))
    await waitFor(() => !!$('[data-test=ops-updated]'))
    expect($('[data-test=ops-updated]')!.textContent).toMatch(/更新于 \d{2}:\d{2}:\d{2}/)
  })

  it('the errors drawer follows the window while it is open', async () => {
    await mount()
    click(distRows()[0].querySelector('[data-test=ops-dist-open]'))
    await waitFor(() => drawerRows().length === 3)
    click($('[data-test=ops-range] [data-value="6h"]'))
    await waitFor(() => ops('request-errors').length === 2)
    expect(ops('request-errors')[1].params).toMatchObject({ time_range: '6h', status_codes: '502', page: 1 })
    await waitFor(() => drawerRows().length === 3)
  })

  it('switched off by the settings, then turned on: coming back to the tab reads the settings again and the panels load, without a reload', async () => {
    await mount(() => setMockFlags({ ops_monitoring_enabled: false }), false)
    await waitFor(() => !!$('[data-test=ops-disabled]'))
    // still off: looked at again, still the empty state, and the ops endpoints are not asked
    setHidden(true)
    setHidden(false)
    await waitFor(() => cap.where('GET', '/admin/settings').length === 2)
    await flushPromises()
    expect($('[data-test=ops-disabled]')).not.toBeNull()
    expect(cap.where('GET', '/admin/ops/')).toHaveLength(0)
    // turned on in the console meanwhile
    setMockFlags({ ops_monitoring_enabled: true })
    setHidden(true)
    setHidden(false)
    await waitFor(() => !$('[data-test=ops-disabled]') && distRows().length === 3)
    expect($('[data-test=ops-range]')).not.toBeNull()
    expect(cap.where('GET', '/admin/settings')).toHaveLength(3)
  })

  it('refused by the endpoints (404 OPS_DISABLED), then turned on: the endpoint\'s own answer brings the panels back', async () => {
    await mount(() => {
      setMockFlags({ ops_monitoring_enabled: false })
      setMockFault({ method: 'GET', path: '/admin/settings', status: 500, body: { code: 500, message: 'x' }, times: 1 })
    }, false)
    await waitFor(() => !!$('[data-test=ops-disabled]'))
    await flushPromises()
    // still off: the probe is refused again and the empty state stays (no flash of empty panels)
    setHidden(true)
    setHidden(false)
    await waitFor(() => cap.where('GET', '/admin/settings').length === 2)
    await flushPromises()
    await flushPromises()
    expect($('[data-test=ops-disabled]')).not.toBeNull()
    setMockFlags({ ops_monitoring_enabled: true })
    setHidden(true)
    setHidden(false)
    await waitFor(() => !$('[data-test=ops-disabled]') && distRows().length === 3 && $$('[data-test=ops-alert]').length === 2)
  })

  it('while switched off the switch is looked at again once a minute, not on every tick', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await mount(() => setMockFlags({ ops_monitoring_enabled: false }), false)
    await waitFor(() => !!$('[data-test=ops-disabled]'))
    const settings = () => cap.where('GET', '/admin/settings').length
    expect(settings()).toBe(1)
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(15000)
      await flushPromises()
    }
    expect(settings()).toBe(1)
    vi.advanceTimersByTime(15000)
    await waitFor(() => settings() === 2)
  })
})

describe('OpsView: polling', () => {
  it('refreshes on an interval, asks nothing while the tab is hidden, and everything at once when it is visible again', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await mount()
    const counts = () => ({ rt: ops('realtime-traffic').length, snap: ops('dashboard/snapshot-v2').length, alerts: ops('alert-events').length })
    expect(counts()).toEqual({ rt: 1, snap: 1, alerts: 1 })

    // first tick: the realtime rate only
    vi.advanceTimersByTime(15000)
    await waitFor(() => counts().rt === 2)
    await flushPromises()
    expect(counts()).toEqual({ rt: 2, snap: 1, alerts: 1 })
    // second tick: the other panels too
    vi.advanceTimersByTime(15000)
    await waitFor(() => counts().rt === 3 && counts().snap === 2 && counts().alerts === 2)
    await flushPromises()
    await flushPromises()

    // hidden: nothing, however long
    setHidden(true)
    const atHide = counts()
    vi.advanceTimersByTime(10 * 60 * 1000)
    await flushPromises()
    await flushPromises()
    expect(counts()).toEqual(atHide)
    expect(atHide).toEqual({ rt: 3, snap: 2, alerts: 2 })

    // visible again: all panels at once, then the interval goes on
    setHidden(false)
    await waitFor(() => counts().rt === 4 && counts().snap === 3 && counts().alerts === 3)
    // A tick that finds the refresh still running is skipped, not queued: the next interval after it picks up.
    await waitFor(() => {
      vi.advanceTimersByTime(15000)
      return counts().rt >= 5
    })
  })

  it('stops with the page', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { w } = await mount()
    w.unmount()
    vi.advanceTimersByTime(60000)
    await flushPromises()
    expect(ops('realtime-traffic')).toHaveLength(1)
    setHidden(false)
    await flushPromises()
    expect(ops('realtime-traffic')).toHaveLength(1)
  })

  it('a hidden tab that was never visible starts polling when it is shown', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    hidden = true
    await mount()
    vi.advanceTimersByTime(60000)
    await flushPromises()
    expect(ops('realtime-traffic')).toHaveLength(1)
    setHidden(false)
    await waitFor(() => ops('realtime-traffic').length === 2)
  })
})

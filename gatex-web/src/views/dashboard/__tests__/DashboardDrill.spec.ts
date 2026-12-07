import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import { routes } from '@/router/routes'
import DashboardModelView from '../DashboardModelView.vue'
import DashboardUserModelView from '../DashboardUserModelView.vue'
import DashboardUserView from '../DashboardUserView.vue'
import { $, $$, btn, captureRequests, click, mountView, pickOption, pickSegment, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'
import { onWall } from './wallParams'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const up = (name: string) => cap.where('GET', `/admin/dashboard/${name}`).filter((c) => !c.url.includes('/gatex/'))
const gx = (name: string) => cap.where('GET', `/gatex/admin/dashboard/${name}`).map(onWall)
const WIN = 'start=2026-11-20T09:00&end=2026-11-20T10:00&granularity=hour'
const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const value = (card: string) => text(`[data-test=drill-card-${card}] [data-test=stat-value]`)
/** A native date-time field: the value, then `change` (the browser fires it once the value is whole), and the field left. */
const setField = (el: HTMLInputElement | null, v: string) => {
  setInput(el, v)
  el!.dispatchEvent(new Event('change', { bubbles: true }))
  el!.dispatchEvent(new FocusEvent('blur'))
}

/** The page has started (the zone is known) and nothing is reading. */
const ready = async () => {
  await waitFor(() => !!$('[data-test=drill-title]'))
  if (!$('[data-test=dash-refresh]')) return
  await waitFor(() => !$('[data-test=dash-refresh]')!.hasAttribute('aria-busy'))
  await flushPromises()
}

async function mountModel(url = `/platform/dashboard/models?model=gpt-5&${WIN}`, setup?: () => void) {
  cap = captureRequests()
  const r = await mountView(DashboardModelView, '/platform/dashboard/models', 'admin@gatex.dev', 0, url, async () => setup?.())
  await ready()
  return r
}
async function mountUser(url = `/platform/dashboard/users/1002?${WIN}`, setup?: () => void) {
  cap = captureRequests()
  const r = await mountView(DashboardUserView, '/platform/dashboard/users/:userId', 'admin@gatex.dev', 0, url, async () => setup?.())
  await ready()
  return r
}
async function mountUserModel(url = `/platform/dashboard/users/1002/models?model=claude-sonnet-4-5&${WIN}`) {
  cap = captureRequests()
  const r = await mountView(DashboardUserModelView, '/platform/dashboard/users/:userId/models', 'admin@gatex.dev', 0, url)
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

describe('the drill-down routes', () => {
  it('are the platform administrator\'s only', () => {
    for (const name of ['platform-dashboard-model', 'platform-dashboard-user', 'platform-dashboard-user-model']) {
      const r = routes.find((x) => x.name === name)!
      expect(r.meta?.roles, name).toEqual(['platform_admin'])
      expect(r.meta?.access, name).toBe('member')
    }
  })
})

describe('model page', () => {
  it('reads the model over the window: GateX takes the minutes (the figures: the model split), upstream the day (the chart)', async () => {
    await mountModel()
    expect(up('trend')).toHaveLength(1)
    expect(up('trend')[0].params).toMatchObject({ start_date: '2026-11-20', end_date: '2026-11-20', granularity: 'hour', model: 'gpt-5' })
    expect(up('trend')[0].params.user_id).toBeUndefined()
    const win = { start_time: '2026-11-20T09:00', end_time: '2026-11-20T10:00', model: 'gpt-5' }
    expect(gx('models')).toHaveLength(1)
    expect(gx('models')[0].params).toMatchObject(win)
    expect(gx('latency-summary')[0].params).toMatchObject(win)
    expect(gx('latency-trend')[0].params).toMatchObject({ ...win, granularity: 'hour' })
    expect(up('stats')).toHaveLength(0)
    expect(cap.where('GET', '/native-users/resolve')).toHaveLength(0)
  })

  it('the eight figures of the model: requests, input (cache included), output, total, RPM and TPM over the window\'s minutes, response and TTFT', async () => {
    await mountModel()
    // 09:20 of 11-20: two gpt-5 requests (Bob's and Admin's); the window is 60 minutes
    expect(value('requests')).toBe('2')
    expect(value('rpm')).toBe('0.03')
    // all the input: Bob 3000 + Admin 1200 uncached, plus the cache (100 + 400); output 800 + 300; input + output is the total
    expect(value('input')).toBe('4.7K')
    expect(value('output')).toBe('1.1K')
    expect(value('total')).toBe('5.8K')
    expect($('[data-test=drill-card-input] [data-test=stat-help-trigger]')!.getAttribute('title')).toContain('含缓存命中与缓存写入')
    expect(value('tpm')).toBe('96.7')
    expect(value('duration')).toBe('3.5s')
    expect(value('ttft')).toBe('600ms')
    expect($('[data-test=drill-stats]')!.textContent).not.toMatch(/NaN|undefined/)
  })

  it('a window that starts mid-hour counts its own minutes: from 09:30 the 09:20 requests are not in the figures', async () => {
    await mountModel('/platform/dashboard/models?model=gpt-5&start=2026-11-20T09:30&end=2026-11-20T10:30&granularity=hour')
    // 10:20 is in; 09:20 is out (the hourly chart still shows the 09:00 hour it starts in, the figures do not)
    expect(value('requests')).toBe('2')
    // 10:20 rows are scaled by 1.1 (input and output, not the cache): 3300 + 1320 uncached, plus the cache 500
    expect(value('input')).toBe('5.1K')
  })

  it('RPM and TPM run from the start to the end of the window, or to now while the end is still ahead', async () => {
    // "now" is 10:00 of the window's day: the window 09:00 ~ 11:00 has had 60 minutes, not 120
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 20, 10, 0))
    try {
      await mountModel('/platform/dashboard/models?model=gpt-5&start=2026-11-20T09:00&end=2026-11-20T11:00&granularity=hour')
      // 09:20 and 10:20 are 4 requests in the window; 2 of them are before "now"... the figures count the window's rows as the server does
      expect(value('rpm')).toBe(String((Number(value('requests')) / 60).toFixed(2)))
      expect($('[data-test=drill-card-rpm] [data-test=stat-help-trigger]')!.getAttribute('title')).toContain('算到现在')
    } finally {
      vi.useRealTimers()
    }
  })

  it('the three trends: tokens by kind, requests, latency; the hours of the window only', async () => {
    await mountModel()
    const legend = (id: string) => $$(`[data-test=drill-trend-${id}] [data-test=chart-legend] li`).map((l) => l.textContent!.trim())
    expect(legend('token')).toEqual(['输入', '输出', '缓存写入', '缓存命中'])
    // the 输入 series is all the input (4.7K for the hour of the two requests), not the 4.2K uncached
    expect($$('[data-test=drill-trend-token] [data-test=chart-hover]').map((e) => e.getAttribute('title')).join('|')).toContain('输入 4.7K')
    expect(legend('requests')).toEqual(['请求'])
    expect(legend('latency')).toEqual(['平均 TTFT', '平均响应'])
    expect($$('[data-test=drill-trend-requests] [data-test=chart-hover]')).toHaveLength(1)
    // each metric wears the colour it has on every chart (metricColours.ts): a solid dot is filled, a dashed series' dot is a ring
    const dot = (id: string) => $$(`[data-test=drill-trend-${id}] [data-test=chart-legend] li > span:first-child`).map((d) => [...d.classList].filter((c) => /^(bg|text)-(brand|success|warning|danger|ink)-/.test(c) || c === 'border-current').join(' '))
    expect(dot('token')).toEqual(['text-brand-500 bg-brand-500', 'text-success-500 bg-success-500', 'text-brand-300 border-current', 'text-brand-300 bg-brand-300'])
    expect(dot('requests')).toEqual(['text-brand-700 bg-brand-700'])
    expect(dot('latency')).toEqual(['text-warning-600 bg-warning-600', 'text-warning-400 bg-warning-400'])
  })

  it('by the minute: the three trends, the south-bound bar and the drawer trend have a point per minute, `HH:mm` on the axis; the tokens are GateX\'s usage trend', async () => {
    const { router } = await mountModel(`/platform/dashboard/models?model=gpt-5&start=2026-11-20T09:00&end=2026-11-20T10:00&granularity=minute`)
    const win = { start_time: '2026-11-20T09:00', end_time: '2026-11-20T10:00', model: 'gpt-5', granularity: 'minute' }
    expect(up('trend')).toHaveLength(0)
    expect(gx('usage-trend')).toHaveLength(1)
    expect(gx('usage-trend')[0].params).toMatchObject(win)
    expect(gx('latency-trend')[0].params).toMatchObject(win)
    await waitFor(() => gx('model-providers').length === 1)
    expect(gx('model-providers')[0].params).toMatchObject(win)
    expect(router.currentRoute.value.query.granularity).toBe('minute')
    // 60 minutes; the two gpt-5 requests of 09:20 in their minute
    expect($$('[data-test=drill-trend-requests] [data-test=chart-hover]')).toHaveLength(60)
    const at = (m: string) => $$('[data-test=drill-trend-requests] [data-test=chart-hover]').find((e) => e.getAttribute('title')!.startsWith(`${m} ·`))!.getAttribute('title')
    expect(at('09:20')).toBe('09:20 · 请求 2')
    expect(at('09:21')).toBe('09:21 · 请求 0')
    expect(text('[data-test=drill-trend-token] [data-test=chart-x-ticks]')).toMatch(/^09:00.*09:59$/)
    // the time bar: a cell per minute (60 are not merged); the drawer's trend on the same minutes
    await waitFor(() => $$('[data-test=south-row]').length > 0)
    expect($$('[data-test=south-row]')[0].querySelectorAll('[data-test=time-bar-cell]')).toHaveLength(60)
    click($$('[data-test=south-row]')[0])
    await waitFor(() => $$('[data-test=provider-chart-ttft] [data-test=chart-hover]').length === 60)
    expect($$('[data-test=provider-chart-ttft] [data-test=chart-hover]')[0].getAttribute('title')).toMatch(/^09:00 ·/)
  })

  it('names the model and the window; the way back is the path\'s first step (no second "返回仪表盘"), with the window and not the model', async () => {
    await mountModel()
    expect(text('[data-test=drill-title]')).toBe('gpt-5')
    expect(text('[data-test=drill-meta]')).toBe('2026-11-20 09:00 ~ 2026-11-20 10:00')
    expect($$('[data-test=dash-breadcrumbs] > *').map((e) => e.textContent!.trim())).toEqual(['仪表盘', '/', '模型详情'])
    expect($('[data-test=page-back]')).toBeNull()
    const href = decodeURIComponent($('[data-test=dash-breadcrumbs] a')!.getAttribute('href')!)
    expect(href).toContain('/platform/dashboard?')
    expect(href).toContain('start=2026-11-20T09:00')
    expect(href).not.toContain('model=')
  })

  it('a window applied here: everything is read again, the address follows; by day reads the chart again, the figures are not read again', async () => {
    const { router } = await mountModel()
    // the window of the address (09:00 ~ 10:00) shows its hours; picking the start applies at once
    expect(($('[data-test=dash-start]') as HTMLInputElement).value).toBe('2026-11-20T09:00')
    expect(($('[data-test=dash-end]') as HTMLInputElement).value).toBe('2026-11-20T10:00')
    setField($('[data-test=dash-start]') as HTMLInputElement, '2026-11-19T00:00')
    await waitFor(() => gx('latency-summary').length === 2)
    await ready()
    // the drill-down reads no comparison: one read of each, for the window
    expect(gx('latency-summary')[1].params).toMatchObject({ start_time: '2026-11-19T00:00', end_time: '2026-11-20T10:00' })
    expect(gx('models')[1].params).toMatchObject({ end_time: '2026-11-20T10:00' })
    expect(router.currentRoute.value.query).toMatchObject({ model: 'gpt-5', start: '2026-11-19T00:00', end: '2026-11-20T10:00', granularity: 'hour' })
    await pickSegment('dash-granularity','按天')
    await waitFor(() => up('trend').length === 3)
    await ready()
    expect(up('trend')[2].params.granularity).toBe('day')
    expect(gx('latency-trend')[2].params.granularity).toBe('day')
    expect(gx('latency-summary')).toHaveLength(2)
    expect(gx('models')).toHaveLength(2)
    expect(router.currentRoute.value.query.granularity).toBe('day')
    // back to hours: already read, nothing is sent
    await pickSegment('dash-granularity','按小时')
    await ready()
    expect(up('trend')).toHaveLength(3)
    expect(gx('latency-trend')).toHaveLength(3)
  })

  it('without a model nothing is asked', async () => {
    await mountModel(`/platform/dashboard/models?${WIN}`)
    expect($('[data-test=drill-no-model]')).not.toBeNull()
    expect(up('trend')).toHaveLength(0)
    expect(gx('latency-summary')).toHaveLength(0)
    expect(gx('models')).toHaveLength(0)
  })

  it('each source fails on its own: the model split (the figures), the trend, the latency summary, the latency trend', async () => {
    const fault = (path: string) => setMockFault({ method: 'GET', path, status: 500, body: { code: 500, message: 'boom' }, times: 1 })
    await mountModel(undefined, () => fault('/gatex/admin/dashboard/models'))
    expect($('[data-test=drill-tokens-error]')).not.toBeNull()
    expect($$('[data-test^=drill-card-]')).toHaveLength(2)
    expect(value('duration')).toBe('3.5s')
    expect($$('[data-test=drill-trend-token] [data-test=chart-legend] li')).toHaveLength(4)
    click(btn('重试', $('[data-test=drill-tokens-error]')!))
    await waitFor(() => !$('[data-test=drill-tokens-error]') && gx('models').length === 2)
    cleanup()
    cap.stop()
    await mountModel(undefined, () => fault('/admin/dashboard/trend'))
    expect($('[data-test=drill-trend-token-error]')).not.toBeNull()
    expect(value('requests')).toBe('2')
    click(btn('重试', $('[data-test=drill-trend-token-error]')!))
    await waitFor(() => !$('[data-test=drill-trend-token-error]') && up('trend').length === 2)
    cleanup()
    cap.stop()
    await mountModel(undefined, () => fault('/gatex/admin/dashboard/latency-summary'))
    expect($('[data-test=drill-latency-error]')).not.toBeNull()
    expect(value('requests')).toBe('2')
    cleanup()
    cap.stop()
    await mountModel(undefined, () => fault('/gatex/admin/dashboard/latency-trend'))
    // the latency card has its own error (and retry); the token and request cards are drawn
    expect($('[data-test=drill-trend-latency-error]')).not.toBeNull()
    expect($$('[data-test=drill-trend-token] [data-test=chart-legend] li')).toHaveLength(4)
    expect($$('[data-test=drill-trend-requests] [data-test=chart-legend] li')).toHaveLength(1)
    expect(value('ttft')).toBe('600ms')
    click(btn('重试', $('[data-test=drill-trend-latency-error]')!))
    await waitFor(() => !$('[data-test=drill-trend-latency-error]') && $$('[data-test=drill-trend-latency] [data-test=chart-legend] li').length === 2)
  })

  it('the latency card does not wait for the tokens, and does not fail with them', async () => {
    // the token trend fails: the latency chart is still drawn
    await mountModel(undefined, () => setMockFault({ method: 'GET', path: '/admin/dashboard/trend', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=drill-trend-token-error]')).not.toBeNull()
    expect($('[data-test=drill-trend-requests-error]')).not.toBeNull()
    expect($('[data-test=drill-trend-latency-error]')).toBeNull()
    expect($$('[data-test=drill-trend-latency] [data-test=chart-legend] li')).toHaveLength(2)
  })

  it('a rolling window stays rolling in the drill-down (range=24h), keeps rolling on refresh, and the way back is the dashboard\'s rolling window', async () => {
    const { router } = await mountModel('/platform/dashboard/models?model=gpt-5&range=24h&granularity=hour')
    expect(router.currentRoute.value.query.range).toBe('24h')
    expect(router.currentRoute.value.query.start).toBeUndefined()
    const href = decodeURIComponent($('[data-test=dash-breadcrumbs] a')!.getAttribute('href')!)
    // the way back names the same window
    expect(href).not.toContain('start=')
    expect(href).toContain('range=24h')
    click($('[data-test=dash-refresh]'))
    await ready()
    expect(router.currentRoute.value.query.range).toBe('24h')
    // a fixed window is named by its start and end
    cleanup()
    cap.stop()
    const fixed = await mountModel()
    expect(fixed.router.currentRoute.value.query.range).toBeUndefined()
    expect(fixed.router.currentRoute.value.query.start).toBe('2026-11-20T09:00')
  })

  it('a window and a granularity picked together are ONE round of reads', async () => {
    await mountModel()
    const before = { summary: gx('latency-summary').length, trend: up('trend').length }
    // a window over 7 days cannot be hourly: the granularity falls back to day in the same move
    // (an end before the start waits: it is not a window)
    setField($('[data-test=dash-end]') as HTMLInputElement, '2026-10-31T00:00')
    await flushPromises()
    expect(gx('latency-summary')).toHaveLength(before.summary)
    setField($('[data-test=dash-start]') as HTMLInputElement, '2026-10-01T00:00')
    await waitFor(() => gx('latency-summary').length === before.summary + 1)
    await ready()
    expect(up('trend').length).toBe(before.trend + 1)
    expect(up('trend').at(-1)!.params.granularity).toBe('day')
    expect(gx('latency-trend').at(-1)!.params.granularity).toBe('day')
  })
})

describe('user page', () => {
  it('reads the user: the figures and the model split (one read), the trend and the latency with the user id; the person is resolved with one request', async () => {
    await mountUser()
    expect(up('trend')).toHaveLength(1)
    expect(up('trend')[0].params).toMatchObject({ user_id: 1002, start_date: '2026-11-20', end_date: '2026-11-20', granularity: 'hour' })
    expect(gx('models')).toHaveLength(1)
    expect(gx('models')[0].params).toMatchObject({ user_id: 1002, start_time: '2026-11-20T09:00', end_time: '2026-11-20T10:00' })
    expect(gx('latency-summary')[0].params).toMatchObject({ user_id: 1002, start_time: '2026-11-20T09:00', end_time: '2026-11-20T10:00' })
    const resolves = cap.where('GET', '/gatex/admin/native-users/resolve')
    expect(resolves).toHaveLength(1)
    expect(String(resolves[0].params.ids)).toBe('1002')
    expect(cap.where('GET', '/admin/users/1002/api-keys')).toHaveLength(1)
    expect(text('[data-test=drill-title]')).toBe('Alice')
    expect(text('[data-test=drill-meta]')).toContain('rd')
    // Alice: 09:20 two requests (her sonnet and haiku rows)
    expect(value('requests')).toBe('2')
  })

  it('an upstream user GateX does not know is named by its id and marked', async () => {
    await mountUser(`/platform/dashboard/users/9001?${WIN}`)
    await waitFor(() => text('[data-test=drill-title]').includes('上游用户'))
    expect(text('[data-test=drill-title]')).toBe('用户 #9001上游用户')
    expect(value('requests')).toBe('1')
  })

  it('the model split of the user: its models, no filter; a model opens that model of that user, with the window', async () => {
    const { router } = await mountUser()
    // by the `model` column, like every filter: Alice's mapped haiku row is known by the requested name
    expect($$('[data-test=dash-models-table] [data-test=dash-model-link]').map((e) => e.textContent).sort()).toEqual(['claude-haiku-4-5', 'claude-sonnet-4-5'])
    expect($('[data-test=dash-model-filter]')).toBeNull()
    click($$('[data-test=dash-model-link]').find((e) => e.textContent === 'claude-sonnet-4-5'))
    await waitFor(() => router.currentRoute.value.path === '/platform/dashboard/users/1002/models')
    expect(router.currentRoute.value.query).toMatchObject({ model: 'claude-sonnet-4-5', start: '2026-11-20T09:00', end: '2026-11-20T10:00', granularity: 'hour' })
  })

  it('the API key narrows the three trends, not the figures; a key of the list, its status said; never the key itself', async () => {
    const { router } = await mountUser()
    expect(document.body.textContent).not.toMatch(/sk-mock/)
    const before = { requests: value('requests'), summary: gx('latency-summary').length, models: gx('models').length }
    await pickOption('drill-key', 'Alice 主密钥')
    await waitFor(() => up('trend').length === 2 && gx('latency-trend').length === 2)
    await ready()
    expect(up('trend')[1].params).toMatchObject({ user_id: 1002, api_key_id: 11 })
    expect(gx('latency-trend')[1].params).toMatchObject({ user_id: 1002, api_key_id: 11 })
    expect(value('requests')).toBe(before.requests)
    expect(gx('latency-summary')).toHaveLength(before.summary)
    expect(gx('models')).toHaveLength(before.models)
    expect(gx('latency-summary')[0].params.api_key_id).toBeUndefined()
    expect(gx('models')[0].params.api_key_id).toBeUndefined()
    expect(router.currentRoute.value.query.key).toBe('11')
    click(document.getElementById('drill-key'))
    await waitFor(() => $$('[role=option]').length > 0)
    // upstream's four statuses (active is not said); the entity-escaped name is shown decoded
    expect($$('[role=option]').map((o) => o.textContent!.trim())).toEqual(['全部 API Key', 'Alice 主密钥', 'Alice 脚本 · 已停用', 'Alice 试用 · 额度用尽', 'Alice 旧版 & 备份 · 已过期'])
    expect(document.body.textContent).not.toMatch(/sk-mock/)
  })

  it('a key in the address narrows the trend from the start; the figures are the user\'s', async () => {
    await mountUser(`/platform/dashboard/users/1002?${WIN}&key=12`)
    expect(up('trend').map((c) => c.params.api_key_id)).toEqual([12])
    expect(gx('models')[0].params.api_key_id).toBeUndefined()
    expect(value('requests')).toBe('2')
  })

  it('by the minute the user and the key narrow GateX\'s usage trend as they narrow upstream\'s', async () => {
    await mountUser('/platform/dashboard/users/1002?start=2026-11-20T09:00&end=2026-11-20T10:00&granularity=minute&key=12')
    expect(up('trend')).toHaveLength(0)
    expect(gx('usage-trend')[0].params).toMatchObject({ user_id: 1002, api_key_id: 12, granularity: 'minute', start_time: '2026-11-20T09:00', end_time: '2026-11-20T10:00' })
    // key 12 is Alice's haiku row at 09:20: one request in that minute
    const at = (m: string) => $$('[data-test=drill-trend-requests] [data-test=chart-hover]').find((e) => e.getAttribute('title')!.startsWith(`${m} ·`))!.getAttribute('title')
    expect(at('09:20')).toBe('09:20 · 请求 1')
  })

  it('the key list fails: its error and retry, the rest of the page is there', async () => {
    await mountUser(undefined, () => setMockFault({ method: 'GET', path: '/admin/users/:id/api-keys', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=drill-keys-error]')).not.toBeNull()
    expect(value('requests')).toBe('2')
    click(btn('重试', $('[data-test=drill-keys-error]')!))
    await waitFor(() => !$('[data-test=drill-keys-error]'))
  })

  it('the model split fails: the figures and the split say so (one read feeds both); the trends and the latency are there', async () => {
    await mountUser(undefined, () => setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/models', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=dash-models-error]')).not.toBeNull()
    expect($('[data-test=drill-tokens-error]')).not.toBeNull()
    expect(value('duration')).not.toBe('')
    expect($$('[data-test=drill-trend-token] [data-test=chart-legend] li')).toHaveLength(4)
    click(btn('重试', $('[data-test=dash-models-error]')!))
    await waitFor(() => !!$('[data-test=dash-models-table]') && !$('[data-test=drill-tokens-error]'))
  })

  it('who the user is could not be read: the id and a notice, not the "upstream user" mark (that says GateX does not know the user)', async () => {
    await mountUser(undefined, () => setMockFault({ method: 'GET', path: '/gatex/admin/native-users/resolve', status: 500, body: { code: 500, message: 'boom' } }))
    await waitFor(() => !!$('[data-test=drill-who-failed]'))
    expect(text('[data-test=drill-who-failed]')).toBe('无法读取用户信息')
    expect(text('[data-test=drill-title]')).toBe('用户 #1002')
    expect($('[data-test=drill-title]')!.textContent).not.toContain('上游用户')
    expect(value('requests')).toBe('2')
  })

  it('only a positive decimal integer is a user: -5, 0, 0x10, 1e3, 007 and abc are not, and nothing is asked for them', async () => {
    for (const bad of ['abc', '-5', '0', '0x10', '1e3', '007']) {
      await mountUser(`/platform/dashboard/users/${bad}?${WIN}`)
      expect($('[data-test=drill-no-user]'), bad).not.toBeNull()
      expect(text('[data-test=drill-no-user]')).toBe('用户编号不对，请从仪表盘的用户排行进入。')
      expect(up('trend'), bad).toHaveLength(0)
      expect(gx('models'), bad).toHaveLength(0)
      expect(cap.where('GET', '/api-keys'), bad).toHaveLength(0)
      cleanup()
      cap.stop()
    }
    await mountUser(`/platform/dashboard/users/1002?${WIN}`)
    expect($('[data-test=drill-no-user]')).toBeNull()
  })

  it('a user that is not an id (second look): nothing is asked', async () => {
    await mountUser(`/platform/dashboard/users/abc?${WIN}`)
    expect($('[data-test=drill-no-user]')).not.toBeNull()
    expect(up('trend')).toHaveLength(0)
    expect(gx('models')).toHaveLength(0)
    expect(cap.where('GET', '/api-keys')).toHaveLength(0)
  })
})

describe('user x model page', () => {
  it('reads the user and the model together; the path leads back through the user, with the window', async () => {
    await mountUserModel()
    expect(up('trend')[0].params).toMatchObject({ user_id: 1002, model: 'claude-sonnet-4-5' })
    expect(gx('latency-summary')[0].params).toMatchObject({ user_id: 1002, model: 'claude-sonnet-4-5' })
    expect(gx('models')[0].params).toMatchObject({ user_id: 1002, model: 'claude-sonnet-4-5' })
    // Alice's sonnet row of 09:20 only
    expect(value('requests')).toBe('1')
    await waitFor(() => text('[data-test=dash-breadcrumbs]').includes('Alice'))
    expect($$('[data-test=dash-breadcrumbs] > *').map((e) => e.textContent!.trim())).toEqual(['仪表盘', '/', 'Alice', '/', 'claude-sonnet-4-5'])
    const back = $('[data-test=page-back]') as HTMLAnchorElement
    expect(back.getAttribute('aria-label')).toContain('返回用户详情')
    const href = decodeURIComponent(back.getAttribute('href')!)
    expect(href).toContain('/platform/dashboard/users/1002?')
    expect(href).toContain('start=2026-11-20T09:00')
    expect(href).not.toContain('model=')
    expect(text('[data-test=drill-title]')).toBe('claude-sonnet-4-5')
  })

  it('a mapped model is known by the name the row records (the requested one): the page the user page lists is not zero; the mapped name (upstream_model) finds nothing', async () => {
    await mountUserModel(`/platform/dashboard/users/1002/models?model=claude-haiku-4-5&${WIN}`)
    // Alice's mapped haiku row of 09:20: one request, 500 + 100 cache read in, 200 out
    expect(value('requests')).toBe('1')
    expect(value('total')).toBe('800')
    expect($$('[data-test=drill-trend-token] [data-test=chart-legend] li')).toHaveLength(4)
    cleanup()
    cap.stop()
    await mountUserModel(`/platform/dashboard/users/1002/models?model=claude-haiku-4-5-20251001&${WIN}`)
    expect(value('requests')).toBe('0')
  })

  it('the user\'s API key travels through this page and back to the user\'s page', async () => {
    const { router } = await mountUserModel(`/platform/dashboard/users/1002/models?model=claude-sonnet-4-5&${WIN}&key=11`)
    expect(router.currentRoute.value.query.key).toBe('11')
    const href = decodeURIComponent(($('[data-test=page-back]') as HTMLAnchorElement).getAttribute('href')!)
    expect(href).toContain('/platform/dashboard/users/1002?')
    expect(href).toContain('key=11')
  })

  it('a user that is not an id is said so (not as a missing model), and nothing is asked', async () => {
    await mountUserModel(`/platform/dashboard/users/abc/models?model=gpt-5&${WIN}`)
    expect(text('[data-test=drill-no-user]')).toBe('用户编号不对，请从仪表盘的用户排行进入。')
    expect($('[data-test=drill-no-model]')).toBeNull()
    expect(up('trend')).toHaveLength(0)
  })
})

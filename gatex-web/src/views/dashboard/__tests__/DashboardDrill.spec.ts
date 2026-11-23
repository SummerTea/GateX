import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import { routes } from '@/router/routes'
import DashboardModelView from '../DashboardModelView.vue'
import DashboardUserModelView from '../DashboardUserModelView.vue'
import DashboardUserView from '../DashboardUserView.vue'
import { $, $$, btn, captureRequests, click, mountView, pickOption, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const up = (name: string) => cap.where('GET', `/admin/dashboard/${name}`).filter((c) => !c.url.includes('/gatex/'))
const gx = (name: string) => cap.where('GET', `/gatex/admin/dashboard/${name}`)
const WIN = 'start=2026-11-20T09:00&end=2026-11-20T10:00&granularity=hour'
const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const value = (card: string) => text(`[data-test=drill-card-${card}] .font-semibold`)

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

  it('the eight figures of the model: requests, input (with cache), output, total, RPM and TPM over the window\'s minutes, response and TTFT', async () => {
    await mountModel()
    // 09:20 of 11-20: two gpt-5 requests (Bob's and Admin's); the window is 60 minutes
    expect(value('requests')).toBe('2')
    expect(value('rpm')).toBe('0.03')
    // Bob 3000 + Admin (1200 + 100 + 400) input, 800 + 300 output
    expect(value('input')).toBe('4.7K')
    expect(value('output')).toBe('1.1K')
    expect(value('total')).toBe('5.8K')
    expect(value('tpm')).toBe('96.7')
    expect(value('duration')).toBe('3.5s')
    expect(value('ttft')).toBe('600ms')
    expect($('[data-test=drill-stats]')!.textContent).not.toMatch(/NaN|undefined/)
  })

  it('a window that starts mid-hour counts its own minutes: from 09:30 the 09:20 requests are not in the figures', async () => {
    await mountModel('/platform/dashboard/models?model=gpt-5&start=2026-11-20T09:30&end=2026-11-20T10:30&granularity=hour')
    // 10:20 is in; 09:20 is out (the hourly chart still shows the 09:00 hour it starts in, the figures do not)
    expect(value('requests')).toBe('2')
    // 10:20 rows are scaled by 1.1 (input and output, not the cache): 3300 + 1320 + 100 + 400
    expect(value('input')).toBe('5.1K')
  })

  it('the three trends: tokens by kind, requests, latency; the hours of the window only', async () => {
    await mountModel()
    const legend = (id: string) => $$(`[data-test=drill-trend-${id}] [data-test=chart-legend] li`).map((l) => l.textContent!.trim())
    expect(legend('token')).toEqual(['输入', '输出', '缓存写入', '缓存读取'])
    expect(legend('requests')).toEqual(['请求'])
    expect(legend('latency')).toEqual(['平均 TTFT', '平均响应'])
    expect($$('[data-test=drill-trend-requests] [data-test=chart-hover]')).toHaveLength(1)
  })

  it('names the model, the window and the way back with the window (not the model)', async () => {
    await mountModel()
    expect(text('[data-test=drill-title]')).toBe('gpt-5')
    expect(text('[data-test=drill-meta]')).toBe('2026-11-20 09:00 ~ 2026-11-20 10:00')
    expect($$('[data-test=dash-breadcrumbs] > *').map((e) => e.textContent!.trim())).toEqual(['仪表盘', '/', '模型详情'])
    const back = $('[data-test=page-back]') as HTMLAnchorElement
    expect(back.textContent).toContain('返回仪表盘')
    const href = decodeURIComponent(back.getAttribute('href')!)
    expect(href).toContain('/platform/dashboard?')
    expect(href).toContain('start=2026-11-20T09:00')
    expect(href).not.toContain('model=')
  })

  it('a window applied here: everything is read again, the address follows; by day reads the chart again, the figures are not read again', async () => {
    const { router } = await mountModel()
    const end = $('[data-test=dash-end]') as HTMLInputElement
    setInput(end, '2026-11-20T11:00')
    await flushPromises()
    expect(gx('latency-summary')).toHaveLength(1)
    click($('[data-test=dash-apply]'))
    await waitFor(() => gx('latency-summary').length === 2)
    await ready()
    expect(gx('latency-summary')[1].params).toMatchObject({ start_time: '2026-11-20T09:00', end_time: '2026-11-20T11:00' })
    expect(gx('models')[1].params).toMatchObject({ end_time: '2026-11-20T11:00' })
    expect(router.currentRoute.value.query).toMatchObject({ model: 'gpt-5', end: '2026-11-20T11:00', granularity: 'hour' })
    click($('[data-test=dash-granularity] [data-value=day]'))
    await waitFor(() => up('trend').length === 3)
    await ready()
    expect(up('trend')[2].params.granularity).toBe('day')
    expect(gx('latency-trend')[2].params.granularity).toBe('day')
    expect(gx('latency-summary')).toHaveLength(2)
    expect(gx('models')).toHaveLength(2)
    expect(router.currentRoute.value.query.granularity).toBe('day')
    // back to hours: already read, nothing is sent
    click($('[data-test=dash-granularity] [data-value=hour]'))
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
    expect($('[data-test=drill-trend-latency-read-error]')).not.toBeNull()
    expect($$('[data-test=drill-trend-token] [data-test=chart-legend] li')).toHaveLength(4)
    expect(value('ttft')).toBe('600ms')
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
    expect($$('[role=option]').map((o) => o.textContent!.trim())).toEqual(['全部 API Key', 'Alice 主密钥', 'Alice 脚本 · 已停用'])
    expect(document.body.textContent).not.toMatch(/sk-mock/)
  })

  it('a key in the address narrows the trend from the start; the figures are the user\'s', async () => {
    await mountUser(`/platform/dashboard/users/1002?${WIN}&key=12`)
    expect(up('trend').map((c) => c.params.api_key_id)).toEqual([12])
    expect(gx('models')[0].params.api_key_id).toBeUndefined()
    expect(value('requests')).toBe('2')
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

  it('a user that is not an id: nothing is asked', async () => {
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
    expect(back.textContent).toContain('返回用户详情')
    const href = decodeURIComponent(back.getAttribute('href')!)
    expect(href).toContain('/platform/dashboard/users/1002?')
    expect(href).toContain('start=2026-11-20T09:00')
    expect(href).not.toContain('model=')
    expect(text('[data-test=drill-title]')).toBe('claude-sonnet-4-5')
  })
})

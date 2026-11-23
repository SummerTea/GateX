import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { GxDateRangePicker } from '@/components/base'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import PlatformDashboardView from '../PlatformDashboardView.vue'
import { $, $$, btn, captureRequests, click, mountView, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const dayStr = (offset: number) => {
  const d = new Date()
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}
const get = (name: string) => cap.where('GET', `/admin/dashboard/${name}`)
const pressed = (group: string) => $(`[data-test=${group}] [aria-pressed=true]`)!.textContent!.trim()

async function mount(setup?: () => void) {
  cap = captureRequests()
  const r = await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, '/platform/dashboard', async () => setup?.())
  await waitFor(() => ['stats', 'trend', 'models', 'groups', 'users-ranking'].every((n) => get(n).length > 0))
  await waitFor(() => !$('[data-test=pd-trend] .animate-pulse') && !$('[data-test=pd-users] .animate-pulse') && !$('[data-test=pd-models] .animate-pulse'))
  await flushPromises()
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

describe('PlatformDashboardView: requests', () => {
  it('reads the cards once and the four range panels for the last seven days, by day, Top 10', async () => {
    await mount()
    const range = { start_date: dayStr(-6), end_date: dayStr(0) }
    expect(get('stats')).toHaveLength(1)
    expect(get('trend')).toHaveLength(1)
    expect(get('trend')[0].params).toMatchObject({ ...range, granularity: 'day' })
    expect(get('models')[0].params).toMatchObject(range)
    expect(get('groups')[0].params).toMatchObject(range)
    expect(get('users-ranking')[0].params).toMatchObject({ ...range, limit: 10 })
    expect(pressed('pd-granularity')).toBe('按天')
  })

  it('by hour asks the trend again with granularity=hour and nothing else', async () => {
    await mount()
    click($('[data-test=pd-granularity] [data-value=hour]'))
    await waitFor(() => get('trend').length === 2)
    expect(get('trend')[1].params).toMatchObject({ start_date: dayStr(-6), end_date: dayStr(0), granularity: 'hour' })
    await flushPromises()
    for (const n of ['stats', 'models', 'groups', 'users-ranking']) expect(get(n)).toHaveLength(1)
  })

  it('another range asks the four panels again with it; the metric switch asks nothing', async () => {
    const { w } = await mount()
    w.findComponent(GxDateRangePicker).vm.$emit('change', { startDate: '2026-11-01', endDate: '2026-11-03' })
    await waitFor(() => get('users-ranking').length === 2 && get('trend').length === 2)
    const range = { start_date: '2026-11-01', end_date: '2026-11-03' }
    for (const n of ['trend', 'models', 'groups', 'users-ranking']) expect(get(n)[1].params).toMatchObject(range)
    expect(get('stats')).toHaveLength(1)
    await waitFor(() => !$('[data-test=pd-trend] .animate-pulse'))
    click($('[data-test=pd-metric] [data-value=actual_cost]'))
    await flushPromises()
    expect(pressed('pd-metric')).toBe('费用')
    expect(get('trend')).toHaveLength(2)
  })

  it('a range over seven days: by hour is disabled with its reason visible, and an hourly view falls back to by day', async () => {
    const { w } = await mount()
    click($('[data-test=pd-granularity] [data-value=hour]'))
    await waitFor(() => get('trend').length === 2)
    w.findComponent(GxDateRangePicker).vm.$emit('change', { startDate: '2026-10-01', endDate: '2026-10-31' })
    await waitFor(() => get('trend').some((c) => c.params.start_date === '2026-10-01'))
    await flushPromises()
    expect(get('trend').filter((c) => c.params.start_date === '2026-10-01').every((c) => c.params.granularity === 'day')).toBe(true)
    expect(pressed('pd-granularity')).toBe('按天')
    expect(($('[data-test=pd-granularity] [data-value=hour]') as HTMLButtonElement).disabled).toBe(true)
    expect($('[data-test=pd-granularity] [data-test=segmented-reason]')!.textContent).toContain('按小时最多查看 7 天')
  })
})

describe('PlatformDashboardView: what is shown', () => {
  it('the cards: keys, accounts by state, active users, requests, tokens, cost, RPM/TPM and average duration', async () => {
    await mount()
    const card = (k: string) => $(`[data-test=pd-card-${k}]`)!.textContent!.replace(/\s+/g, ' ')
    expect(card('keys')).toContain('27 / 31')
    expect(card('accounts')).toContain('4 / 1 / 1 / 0')
    expect(card('activeUsers')).toContain('9 / 42')
    expect(card('cost')).toContain('$21.0525 / $2,105.2500')
    expect(card('rate')).toContain('12')
    expect($$('[data-test^=pd-card-]')).toHaveLength(8)
    expect($('[data-test=pd-stats]')!.textContent).not.toMatch(/NaN|undefined/)
  })

  it('group split and the ranking of upstream users (so labelled), highest cost first', async () => {
    await mount()
    const groupRows = $$('[data-test=pd-groups] tbody tr').filter((r) => r.querySelector('td'))
    expect(groupRows.map((r) => r.querySelector('td')!.textContent!.trim())).toEqual(['Claude 标准', 'OpenAI 高峰'])
    expect($('[data-test=pd-users] h3')!.textContent).toBe('用户 Top 10（按费用）')
    // The person and team behind each upstream user; one GateX does not know keeps its upstream address, marked.
    expect($$('[data-test=pd-users-list] li').map((li) => li.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
      '1Alicerd$9.5000 · 800',
      '2Bobplatform$7.2500 · 640',
      '3平台管理员root$4.3025 · 400',
      '4legacy@upstream.invalid上游用户$1.5000 · 30'
    ])
    expect($$('[data-test=pd-user-upstream]')).toHaveLength(1)
  })

  it('the ranking is resolved with ONE request for its user ids (de-duplicated); a failed resolve keeps the upstream addresses', async () => {
    await mount()
    const resolves = () => cap.where('GET', '/gatex/admin/native-users/resolve')
    expect(resolves()).toHaveLength(1)
    expect(String(resolves()[0].params.ids).split(',').sort()).toEqual(['1001', '1002', '1004', '9001'])
    // another range: the same users, already known to this page, are not asked about again
    click($('[data-test=pd-granularity] [data-value=hour]'))
    await flushPromises()
    expect(resolves()).toHaveLength(1)
    cleanup()
    cap.stop()
    await mount(() => setMockFault({ method: 'GET', path: '/gatex/admin/native-users/resolve', status: 500, body: { code: 500, message: 'boom' } }))
    expect($$('[data-test=pd-users-list] li')).toHaveLength(4)
    expect($$('[data-test=pd-user-upstream]').map((e) => e.textContent)).toEqual(['rd-alice@gatex.dev', 'rd-bob@gatex.dev', 'admin@gatex.dev', 'legacy@upstream.invalid'])
    expect($('[data-test=pd-users-error]')).toBeNull()
    expect($('[data-test=pd-users-unresolved]')!.textContent).toBe('无法读取用户信息')
  })

  it('the platform administrator sees the 全平台 / 团队 tabs, 全平台 current', async () => {
    await mount()
    expect($$('[data-test=dashboard-tabs] a').map((a) => [a.textContent!.trim(), a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual([
      ['全平台', '/platform/dashboard', 'page'],
      ['团队', '/team/dashboard', null]
    ])
    expect($$('a[href^="/console/"]')).toHaveLength(0)
  })
})

describe('PlatformDashboardView: a panel fails on its own', () => {
  it('the trend fails: its error and retry; the other panels are there', async () => {
    await mount(() => setMockFault({ method: 'GET', path: '/admin/dashboard/trend', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=pd-trend-error]')).not.toBeNull()
    expect($$('[data-test^=pd-card-]')).toHaveLength(8)
    expect($$('[data-test=pd-users-list] li')).toHaveLength(4)
    click(btn('重试', $('[data-test=pd-trend-error]')!))
    await waitFor(() => !$('[data-test=pd-trend-error]') && get('trend').length === 2)
  })

  it('the cards fail: an error with a retry instead of the cards', async () => {
    await mount(() => setMockFault({ method: 'GET', path: '/admin/dashboard/stats', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    await waitFor(() => !!$('[data-test=pd-stats-error]'))
    expect($$('[data-test^=pd-card-]')).toHaveLength(0)
    click(btn('重试', $('[data-test=pd-stats-error]')!))
    await waitFor(() => $$('[data-test^=pd-card-]').length === 8)
  })

  it('an empty platform: no data in every panel, no errors', async () => {
    const empty = (key: string) => ({ code: 0, message: 'success', data: { [key]: null } })
    await mount(() => {
      setMockFault({ method: 'GET', path: '/admin/dashboard/trend', body: empty('trend') })
      setMockFault({ method: 'GET', path: '/admin/dashboard/models', body: empty('models') })
      setMockFault({ method: 'GET', path: '/admin/dashboard/groups', body: empty('groups') })
      setMockFault({ method: 'GET', path: '/admin/dashboard/users-ranking', body: empty('ranking') })
    })
    expect($$('[data-test$=-error]')).toHaveLength(0)
    expect($('[data-test=pd-users-list]')).toBeNull()
    expect($('[data-test=pd-groups]')!.textContent).toContain('暂无数据')
  })
})

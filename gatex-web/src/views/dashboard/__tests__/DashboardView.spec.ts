import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RouterView } from 'vue-router'
import { cleanup, mountReal, $, $$ } from '@/components/base/__tests__/real'
import DashboardView from '../DashboardView.vue'
import { captureRequests, loginAs, makeRouter, waitFor } from '@/views/keys/__tests__/helpers'
import { setMockFault } from '@/api/mock'

const usage = vi.hoisted(() => ({ fail: false }))
vi.mock('@/api/usage', async (orig) => {
  const real = await orig<typeof import('@/api/usage')>()
  return { ...real, getDashboardStats: (...a: Parameters<typeof real.getDashboardStats>) => (usage.fail ? Promise.reject({ status: 500, message: '统计服务异常' }) : real.getDashboardStats(...a)) }
})

vi.setConfig({ testTimeout: 15000 })

async function mountDash(email: string, index = 0) {
  const { pinia } = await loginAs(email, index)
  const router = await makeRouter(DashboardView, '/dashboard')
  mountReal(RouterView, { global: { plugins: [router, pinia] } })
}

beforeEach(() => (usage.fail = false))
afterEach(cleanup)

describe('DashboardView', () => {
  it('renders context, four stat cards from /usage/dashboard/stats, trend and recent keys', async () => {
    await mountDash('alice@gatex.dev', 0)
    expect($('[data-test=stat-skeleton]')).not.toBeNull()
    await waitFor(() => !$('[data-test=stat-skeleton]'))
    const ctx = $('[data-test=dash-context]')!.textContent!
    expect(ctx).toContain('欢迎回来，Alice')
    expect(ctx).toContain('研发中心（rd）')
    expect(ctx).toContain('团队管理员')
    const cards = $('[data-test=stats-row]')!.textContent!
    for (const s of ['今日请求数', '今日 Token', '今日消耗', 'API 密钥', '222', '3 / 6', '$2.34']) expect(cards).toContain(s)
    await waitFor(() => !!$('[data-test=trend-bars]') && $$('[data-test=recent-panel] tbody tr').length > 0)
    expect($$('[data-test=trend-bars] > div')).toHaveLength(7)
    expect($('[data-test=recent-panel]')!.textContent).toMatch(/sk-…\w{4}/)
  })

  it('shows per-team data and an empty recent list', async () => {
    await mountDash('alice@gatex.dev', 1)
    await waitFor(() => !!$('[data-test=trend-empty]'))
    expect($('[data-test=stats-row]')!.textContent).toContain('0 / 0')
    await waitFor(() => !!$('[data-test=recent-panel] [data-test=list-empty]'))
  })

  it('shows an error state and recovers on retry', async () => {
    usage.fail = true
    await mountDash('bob@gatex.dev')
    await waitFor(() => !!$('[data-test=stats-error]'))
    expect($('[data-test=stats-error]')!.textContent).toContain('统计服务异常')
    usage.fail = false
    ;([...$('[data-test=stats-error]')!.querySelectorAll('button')].find((b) => b.textContent!.includes('重试')) as HTMLElement).click()
    await waitFor(() => !!$('[data-test=stats-row]') && !$('[data-test=stats-error]') && !$('[data-test=stat-skeleton]'))
    expect($('[data-test=stats-row]')!.textContent).toContain('1.3K')
  })

  it('fills the days the backend omits with 0: 7 labelled days, no bar for zero days, accessible summary', async () => {
    await mountDash('alice@gatex.dev', 0)
    await waitFor(() => !!$('[data-test=trend-bars]'))
    const chart = $('[data-test=trend-bars]')!
    expect(chart.getAttribute('role')).toBe('img')
    expect($$('[data-test=trend-bars] > div')).toHaveLength(7)
    const bars = $$('[data-test=trend-bar]')
    expect(bars.length).toBeGreaterThan(0)
    expect(bars.length).toBeLessThan(7)
    const label = chart.getAttribute('aria-label')!
    expect(label).toContain('近 7 天请求数')
    expect(label.match(/\d\d-\d\d \d+/g)).toHaveLength(7)
    expect(label).toMatch(/ 0(，|$)/) // zero days are spelled out
    // The request asks for exactly the local 7-day window.
    expect($$('[data-test=trend-bars] > div > span').map((e) => e.textContent)).toHaveLength(7)
  })

  it('recent keys: the larger window is filtered and sorted client-side (NULL last_used first for DESC)', async () => {
    await loginAs('bob@gatex.dev')
    const cap = captureRequests()
    try {
      await mountDash('bob@gatex.dev')
      await waitFor(() => $$('[data-test=recent-panel] tbody tr').length === 5 && !$('[data-test=recent-panel] .animate-pulse'))
      const keysCall = cap.where('GET', '/keys')[0]
      expect(keysCall.params).toMatchObject({ page: 1, page_size: 100, sort_by: 'last_used_at', sort_order: 'desc' })
      const times = $$('[data-test=recent-panel] tbody tr').map((r) => r.querySelectorAll('td')[2].textContent!.trim())
      expect(times.every((x) => /^\d{4}-/.test(x))).toBe(true)
      expect(times).toEqual(times.slice().sort().reverse())
    } finally {
      cap.stop()
    }
  })

  it('no groups: no 新建密钥 CTA; a team admin is pointed at the group grants', async () => {
    await mountDash('alice@gatex.dev', 1)
    await waitFor(() => !!$('[data-test=recent-panel] [data-test=list-empty]'))
    const panel = $('[data-test=recent-panel]')!.textContent!
    expect(panel).toContain('分组授权')
    expect(panel).not.toContain('联系团队管理员')
    expect([...panel.matchAll(/新建密钥/g)]).toHaveLength(0)
  })

  it('no groups: a plain member is told to ask the team admin', async () => {
    await loginAs('bob@gatex.dev')
    setMockFault({ method: 'GET', path: '/groups/available', status: 200, body: { code: 0, message: 'success', data: [] } })
    const { pinia } = await loginAs('bob@gatex.dev')
    setMockFault({ method: 'GET', path: '/groups/available', status: 200, body: { code: 0, message: 'success', data: [] } })
    setMockFault({ method: 'GET', path: '/keys', status: 200, body: { code: 0, message: 'success', data: { items: [], total: 0, page: 1, page_size: 100, pages: 1 } } })
    const router = await makeRouter(DashboardView, '/dashboard')
    mountReal(RouterView, { global: { plugins: [router, pinia] } })
    await waitFor(() => !!$('[data-test=recent-panel] [data-test=list-empty]'))
    expect($('[data-test=recent-panel]')!.textContent).toContain('联系团队管理员')
  })

  it('the day note names the server day and the timezone', async () => {
    await mountDash('alice@gatex.dev', 0)
    await waitFor(() => !!$('[data-test=tz-note]'))
    expect($('[data-test=tz-note]')!.textContent).toContain('服务器日期')
    expect($('[data-test=tz-note]')!.textContent).toMatch(/\（.+\）/)
  })
})

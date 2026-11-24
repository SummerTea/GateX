import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import { setMockComplianceRequired, setMockFlags } from '@/api/mock/adminData'
import { setMockFault } from '@/api/mock'
import { setHttpHooks } from '@/api/http'
import { getAdminSettings } from '@/api/settings'
import { FEATURES_RETRY_BASE_MS, useFeaturesStore } from '@/stores/features'
import AppSidebar from '../AppSidebar.vue'
import { $, $$, captureRequests, loginAs, waitFor } from '../../views/team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

afterEach(() => {
  vi.restoreAllMocks()
  setHttpHooks({ getEpoch: () => 0, onGatexSessionInvalid: () => {}, recoverUpstreamSession: async () => false, onUpstreamSessionLost: () => {} })
  cleanup()
})

async function open(email: string, index = 0, path = '/dashboard', setup?: () => void) {
  const { pinia } = await loginAs(email, index)
  setup?.()
  const cap = captureRequests()
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<i/>' } }] })
  await router.push(path)
  mountReal(AppSidebar, { props: { open: true }, global: { plugins: [router, pinia] } })
  await flushPromises()
  // Resolves once the reads the sidebar started have been answered (it sends nothing by itself then).
  const answered = () => useFeaturesStore(pinia).ensure({ admin: email === 'admin@gatex.dev' })
  return { router, cap, answered }
}

const labels = () => $$('nav a').map((a) => a.textContent!.trim())
const sections = () => $$('nav > div > div').map((d) => d.textContent!.trim())
const settled = async () => {
  await flushPromises()
  await flushPromises()
}

describe('AppSidebar menu per role (v1-plan section 2)', () => {
  it('a member', async () => {
    await open('bob@gatex.dev', 0)
    expect(sections()).toEqual(['总览', '模型服务', '用量与计费'])
    expect(labels()).toEqual(['仪表盘', 'API 密钥', '模型目录', '调用明细', '账单 & 充值'])
    expect($$('nav a').find((a) => a.textContent!.trim() === '模型目录')!.getAttribute('href')).toBe('/catalog')
    // a member's one view is 我的
    expect($$('nav a').find((a) => a.textContent!.trim() === '仪表盘')!.getAttribute('href')).toBe('/dashboard')
  })

  it('a team admin', async () => {
    await open('alice@gatex.dev', 0)
    expect(sections()).toEqual(['总览', '模型服务', '用量与计费', '团队'])
    // one 仪表盘 entry (no separate 工作台), opening on 团队
    expect(labels()).toEqual(['仪表盘', 'API 密钥', '模型目录', '限流策略', '调用明细', '账单 & 充值', '团队管理'])
    expect($$('nav a').find((a) => a.textContent!.trim() === '限流策略')!.getAttribute('href')).toBe('/team/limits')
    expect($$('nav a').find((a) => a.textContent!.trim() === '仪表盘')!.getAttribute('href')).toBe('/team/dashboard')
    expect($$('[data-test=external-mark]')).toHaveLength(0)
  })

  it('the platform admin: every console link carries the external mark, and none is a router link', async () => {
    const { cap } = await open('admin@gatex.dev', 0)
    await waitFor(() => labels().includes('支付') && labels().includes('运维监控')) // the flags arrive after the first render
    expect(sections()).toEqual(['总览', '模型服务', '用量与计费', '团队', '系统', '高级控制台'])
    expect(labels()).toEqual([
      '仪表盘', '运维监控', 'API 密钥',
      '模型目录', '模型供应商', '路由策略', '限流策略',
      '调用明细', '账单 & 充值',
      '团队管理',
      '用户管理', '公告管理', '审计日志', '系统状态',
      '系统设置', '代理', '渠道监控', '内容审核', '提示词审计', '兑换码', '支付', '插件', '渠道'
    ])
    const external = $$('nav a').filter((a) => a.querySelector('[data-test=external-mark]'))
    expect(external).toHaveLength(labels().length - 13) // the 13 native pages are plain router links
    expect(external.every((a) => a.getAttribute('href')!.startsWith('/console/'))).toBe(true)
    // the exact console targets, each of them once
    const href = (label: string) => $$('nav a').find((a) => a.textContent!.trim() === label)!.getAttribute('href')
    expect(href('仪表盘')).toBe('/platform/dashboard')
    expect(href('运维监控')).toBe('/platform/ops')
    expect(href('模型目录')).toBe('/catalog')
    expect(href('公告管理')).toBe('/platform/announcements')
    expect(href('审计日志')).toBe('/platform/audit')
    expect(href('账单 & 充值')).toBe('/billing')
    expect(href('模型供应商')).toBe('/platform/providers')
    expect(href('路由策略')).toBe('/console/admin/groups')
    expect(href('限流策略')).toBe('/team/limits')
    expect(href('系统设置')).toBe('/console/admin/settings')
    expect(href('代理')).toBe('/console/admin/proxies')
    expect(href('渠道监控')).toBe('/console/admin/channels/monitor')
    expect(href('内容审核')).toBe('/console/admin/risk-control')
    expect(href('提示词审计')).toBe('/console/admin/prompt-audit')
    expect(href('兑换码')).toBe('/console/admin/redeem')
    expect(href('支付')).toBe('/console/admin/orders')
    expect(href('插件')).toBe('/console/admin/plugins')
    expect(href('渠道')).toBe('/console/admin/channels')
    expect(href('用户管理')).toBe('/platform/users')
    const hrefs = external.map((a) => a.getAttribute('href'))
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(labels()).not.toContain('分组')
    expect(labels()).not.toContain('上游用户')
    expect(cap.where('GET', '/settings/public')).toHaveLength(1)
    expect(cap.where('GET', '/admin/settings')).toHaveLength(1)
  })

  it('the payment link is hidden while the upstream payment switch is off', async () => {
    await open('admin@gatex.dev', 0, '/dashboard', () => setMockFlags({ payment_enabled: false }))
    await waitFor(() => labels().length > 20)
    await flushPromises()
    expect(labels()).not.toContain('支付')
    expect(labels()).toContain('兑换码')
  })
})

describe('AppSidebar: 运维监控 is a native page, offered whatever ops_monitoring_enabled says', () => {
  it('off: the entry stays (the page says the switch is off) and leads to the native page', async () => {
    const { cap, answered } = await open('admin@gatex.dev', 0, '/dashboard', () => setMockFlags({ ops_monitoring_enabled: false }))
    await waitFor(() => labels().includes('支付'))
    await answered()
    await settled()
    expect(cap.where('GET', '/admin/settings')).toHaveLength(1)
    expect($$('nav a').find((a) => a.textContent!.trim() === '运维监控')!.getAttribute('href')).toBe('/platform/ops')
    expect(labels()).toContain('仪表盘')
  })

  it('unreadable (500): the link is shown', async () => {
    const { cap } = await open('admin@gatex.dev', 0, '/dashboard', () => {
      setMockFlags({ ops_monitoring_enabled: false })
      setMockFault({ method: 'GET', path: '/admin/settings', status: 500, body: { code: 500, message: 'x' }, times: 1 })
    })
    await waitFor(() => labels().includes('运维监控'))
    expect(cap.where('GET', '/admin/settings')).toHaveLength(1)
  })

  it('unreadable because compliance is not acknowledged (423): the link is shown and nobody is sent to the confirmation page', async () => {
    const onComplianceRequired = vi.fn()
    setHttpHooks({ getEpoch: () => 0, onGatexSessionInvalid: () => {}, recoverUpstreamSession: async () => false, onUpstreamSessionLost: () => {}, onComplianceRequired })
    const { cap } = await open('admin@gatex.dev', 0, '/dashboard', () => setMockComplianceRequired(true))
    await waitFor(() => labels().includes('运维监控'))
    await settled()
    expect(cap.where('GET', '/admin/settings')).toHaveLength(1)
    expect(onComplianceRequired).not.toHaveBeenCalled()
    // A page's own read of the same endpoint still does (the hook is what navigates).
    await expect(getAdminSettings()).rejects.toMatchObject({ status: 423 })
    expect(onComplianceRequired).toHaveBeenCalledTimes(1)
  })

  it('only the platform administrator asks for the admin settings; everyone reads the public ones', async () => {
    const { cap, answered } = await open('alice@gatex.dev', 0)
    await answered()
    await settled()
    expect(cap.where('GET', '/settings/public')).toHaveLength(1)
    expect(cap.where('GET', '/admin/settings')).toHaveLength(0)
    expect(labels()).not.toContain('运维监控')
  })
})

describe('AppSidebar: a failed read of the public settings is retried, with a backoff', () => {
  it('unknown counts as off; the next navigation after the backoff reads again and the links appear', async () => {
    const { cap, router, answered } = await open('admin@gatex.dev', 0, '/dashboard', () => setMockFault({ method: 'GET', path: '/settings/public', status: 500, body: { code: 500, message: 'x' }, times: 1 }))
    await waitFor(() => labels().includes('运维监控'))
    await answered()
    expect(labels()).not.toContain('支付')
    expect(labels()).not.toContain('内容审核')
    expect(cap.where('GET', '/settings/public')).toHaveLength(1)

    // Navigations inside the backoff send nothing: no tight loop.
    const start = Date.now()
    const now = vi.spyOn(Date, 'now').mockImplementation(() => start + 1000)
    await router.push('/keys')
    await settled()
    await router.push('/usage')
    await settled()
    expect(cap.where('GET', '/settings/public')).toHaveLength(1)
    expect(labels()).not.toContain('支付')

    // After it, the next navigation reads again; this time the endpoint answers.
    now.mockImplementation(() => start + FEATURES_RETRY_BASE_MS + 1000)
    await router.push('/dashboard')
    await waitFor(() => labels().includes('支付'))
    expect(labels()).toContain('内容审核')
    expect(cap.where('GET', '/settings/public')).toHaveLength(2)

    // Read: later navigations ask for neither settings again.
    await router.push('/keys')
    await settled()
    expect(cap.where('GET', '/settings/public')).toHaveLength(2)
    expect(cap.where('GET', '/admin/settings')).toHaveLength(1)
    now.mockRestore()
  })

  it('the wait doubles after a second failure', async () => {
    const { cap, router, answered } = await open('bob@gatex.dev', 0, '/dashboard', () => setMockFault({ method: 'GET', path: '/settings/public', status: 500, body: { code: 500, message: 'x' }, times: 2 }))
    await answered()
    expect(cap.where('GET', '/settings/public')).toHaveLength(1)
    const start = Date.now()
    const now = vi.spyOn(Date, 'now').mockImplementation(() => start + FEATURES_RETRY_BASE_MS + 500)
    await router.push('/keys')
    await waitFor(() => cap.where('GET', '/settings/public').length === 2) // fails again
    await answered()
    expect(cap.where('GET', '/settings/public')).toHaveLength(2)
    now.mockImplementation(() => start + FEATURES_RETRY_BASE_MS * 2 + 500) // one base wait after the second failure: too early
    await router.push('/usage')
    await settled()
    expect(cap.where('GET', '/settings/public')).toHaveLength(2)
    now.mockImplementation(() => start + FEATURES_RETRY_BASE_MS * 3 + 1000)
    await router.push('/dashboard')
    await waitFor(() => cap.where('GET', '/settings/public').length === 3)
    now.mockRestore()
  })
})

describe('AppSidebar highlight', () => {
  it('调用明细 is highlighted on its team and platform lists too', async () => {
    await open('admin@gatex.dev', 0, '/usage/all')
    const link = () => $$('nav a').find((a) => a.textContent!.trim() === '调用明细')!
    expect(link().className).toContain('text-brand-600')
    cleanup()
    await open('alice@gatex.dev', 0, '/usage/team')
    expect(link().className).toContain('text-brand-600')
    cleanup()
    await open('alice@gatex.dev', 0, '/keys')
    expect(link().className).not.toContain('text-brand-600')
  })

  it('账单 & 充值 is one entry for every role and highlighted on its team and platform views; the console subscriptions link is not in the menu', async () => {
    const link = () => $$('nav a').filter((a) => a.textContent!.trim() === '账单 & 充值')
    await open('admin@gatex.dev', 0, '/billing/all')
    expect(link()).toHaveLength(1)
    expect(link()[0].className).toContain('text-brand-600')
    expect(link()[0].getAttribute('href')).toBe('/billing')
    expect($$('nav a').some((a) => a.getAttribute('href') === '/console/admin/subscriptions')).toBe(false)
    cleanup()
    await open('alice@gatex.dev', 0, '/billing/team')
    expect(link()[0].className).toContain('text-brand-600')
    cleanup()
    await open('bob@gatex.dev', 0, '/billing')
    expect(link()).toHaveLength(1)
    expect(link()[0].className).toContain('text-brand-600')
    cleanup()
    await open('alice@gatex.dev', 0, '/keys')
    expect(link()[0].className).not.toContain('text-brand-600')
  })

  it('仪表盘 is one entry that stays highlighted on every view and on the drill-downs', async () => {
    const link = () => $$('nav a').find((a) => a.textContent!.trim() === '仪表盘')!
    await open('admin@gatex.dev', 0, '/team/dashboard')
    expect(link().className).toContain('text-brand-600')
    expect($$('nav a').filter((a) => a.textContent!.trim() === '仪表盘')).toHaveLength(1)
    // it opens on the widest view of the role
    expect(link().getAttribute('href')).toBe('/platform/dashboard')
    for (const path of ['/platform/dashboard', '/dashboard', '/platform/dashboard/models', '/platform/dashboard/users/3', '/platform/dashboard/users/3/models']) {
      cleanup()
      await open('admin@gatex.dev', 0, path)
      expect(link().className, path).toContain('text-brand-600')
    }
    cleanup()
    await open('alice@gatex.dev', 0, '/dashboard')
    expect(link().className).toContain('text-brand-600')
    expect(link().getAttribute('href')).toBe('/team/dashboard')
  })

  it('团队管理 is highlighted on both of its pages', async () => {
    await open('alice@gatex.dev', 0, '/team/members')
    const link = $$('nav a').find((a) => a.textContent!.trim() === '团队管理')!
    expect(link.className).toContain('text-brand-600')
    expect($('nav a[href="/team/teams"]')).not.toBeNull()
  })
})

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installMock, resetMockState, setMockBackendMode } from '@/api/mock'
import { createAppRouter } from '@/router'
import { pageNav } from '@/session/enter'
import * as storage from '@/session/storage'
import { useSessionStore } from '@/stores/session'
import LoginView from '../LoginView.vue'
import SelectTeamView from '../SelectTeamView.vue'

const opts = { timeout: 4000 }

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  installMock()
  resetMockState()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_n: string, cb: () => unknown) => cb() } })
})
afterEach(() => vi.restoreAllMocks())

async function openLogin(query = '') {
  const router = createAppRouter(createMemoryHistory())
  await router.push(`/login${query}`)
  const wrapper = mount(LoginView, { global: { plugins: [router] } })
  return { router, wrapper }
}

async function submitLogin(wrapper: ReturnType<typeof mount>, email: string, password: string) {
  await wrapper.find('input[type="email"]').setValue(email)
  await wrapper.find('input[type="password"]').setValue(password)
  await wrapper.find('form').trigger('submit')
}

describe('LoginView', () => {
  it('a wrong password shows an error and stores nothing', async () => {
    const { wrapper, router } = await openLogin()
    await submitLogin(wrapper, 'bob@gatex.dev', 'wrong-password')
    await vi.waitFor(() => expect(wrapper.text()).toContain('邮箱或密码错误'), opts)
    expect(localStorage.length).toBe(0)
    expect(router.currentRoute.value.name).toBe('login')
  })

  it('honours a safe redirect through the sanitiser (single membership auto-selects)', async () => {
    const { wrapper, router } = await openLogin('?redirect=/keys')
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/keys'), opts)
    expect(storage.getAuthToken()).toBeTruthy()
  })

  it.each(['//evil.com', 'https://evil.com', '/\\evil.com', '/login?redirect=//evil.com'])('ignores the unsafe redirect %s', async (bad) => {
    const assign = vi.spyOn(pageNav, 'assign').mockImplementation(() => {})
    const { wrapper, router } = await openLogin(`?redirect=${encodeURIComponent(bad)}`)
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/dashboard'), opts)
    expect(assign).not.toHaveBeenCalled()
  })

  it('/console/ redirect: full page load for platform admins, dashboard for everyone else', async () => {
    const assign = vi.spyOn(pageNav, 'assign').mockImplementation(() => {})
    const admin = await openLogin('?redirect=/console/admin/accounts')
    await submitLogin(admin.wrapper, 'admin@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/console/admin/accounts'), opts)
    admin.wrapper.unmount()

    localStorage.clear()
    setActivePinia(createPinia())
    assign.mockClear()
    const bob = await openLogin('?redirect=/console/admin/accounts')
    await submitLogin(bob.wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(bob.router.currentRoute.value.path).toBe('/dashboard'), opts)
    expect(assign).not.toHaveBeenCalled()
  })

  it('multiple memberships go to /select-team keeping the redirect', async () => {
    const { wrapper, router } = await openLogin('?redirect=/usage')
    await submitLogin(wrapper, 'alice@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('select-team'), opts)
    expect(router.currentRoute.value.query.redirect).toBe('/usage')
  })
})

async function openSelectTeam(email: string, query = '') {
  const router = createAppRouter(createMemoryHistory())
  const session = useSessionStore()
  await session.login(email, 'gatex123')
  await router.push(`/select-team${query}`)
  const wrapper = mount(SelectTeamView, { global: { plugins: [router] } })
  await flushPromises()
  return { router, wrapper, session }
}

describe('SelectTeamView', () => {
  it('password-change branch: the form comes first, then the team is entered', async () => {
    const { wrapper, router } = await openSelectTeam('newbie@gatex.dev')
    const inputs = wrapper.findAll('input[type="password"]')
    expect(inputs).toHaveLength(3)
    await inputs[0].setValue('gatex123')
    await inputs[1].setValue('a-new-password')
    await inputs[2].setValue('a-new-password')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/dashboard'), opts)
    expect(useSessionStore().mustChangePassword).toBe(false)
    expect(storage.getAuthToken()).toBeTruthy()
  })

  it('password-change branch: mismatching confirmation is rejected client side', async () => {
    const { wrapper } = await openSelectTeam('newbie@gatex.dev')
    const inputs = wrapper.findAll('input[type="password"]')
    await inputs[0].setValue('gatex123')
    await inputs[1].setValue('a-new-password')
    await inputs[2].setValue('different-password')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('两次输入的密码不一致')
  })

  it('TOTP: required, invalid (stays on the step), cancel, then success', async () => {
    const { wrapper, router } = await openSelectTeam('totp@gatex.dev')
    await wrapper.find('ul button').trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('该账号已启用两步验证'), opts)
    expect(localStorage.getItem('gatex:session')).toBeTruthy()

    await wrapper.find('input').setValue('000000')
    await wrapper.findAll('button').find((b) => b.text() === '确认')!.trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('验证码错误，请重试'), opts)
    expect(localStorage.getItem('gatex:session')).toBeTruthy()
    expect(storage.getAuthToken()).toBeNull()

    await wrapper.findAll('button').find((b) => b.text() === '取消')!.trigger('click')
    expect(wrapper.find('ul').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('验证码错误')

    await wrapper.find('ul button').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('input').exists()).toBe(true), opts)
    await wrapper.find('input').setValue('123456')
    await wrapper.findAll('button').find((b) => b.text() === '确认')!.trigger('click')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/dashboard'), opts)
    expect(storage.getUpstreamUser()!.role).toBe('admin')
  })

  it('backend mode: shows the translated error and keeps the session', async () => {
    const { wrapper, router } = await openSelectTeam('alice@gatex.dev')
    setMockBackendMode(true)
    await wrapper.find('ul button').trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('后端模式'), opts)
    expect(router.currentRoute.value.name).toBe('select-team')
    expect(localStorage.getItem('gatex:session')).toBeTruthy()
  })

  it('with a live team session a pick does a full page load (same path as the switcher)', async () => {
    const assign = vi.spyOn(pageNav, 'assign').mockImplementation(() => {})
    const { wrapper, session, router } = await openSelectTeam('alice@gatex.dev', '?redirect=/usage')
    await wrapper.find('ul button').trigger('click')
    await vi.waitFor(() => expect(session.hasMember).toBe(true), opts)
    expect(assign).not.toHaveBeenCalled() // first selection is in-app
    // The in-app navigation loads a lazy route chunk; wait for it before clicking again, and for the
    // button to be enabled (it is disabled while a selection is in flight).
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/usage'), opts)
    await flushPromises()
    await router.push('/select-team?redirect=/usage')
    await flushPromises()
    await vi.waitFor(() => expect(wrapper.find('ul button').attributes('disabled')).toBeUndefined(), opts)
    await wrapper.find('ul button').trigger('click')
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/usage'), opts)
  })
})

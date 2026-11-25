import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MOCK_CAPTCHA_PROOF,
  MOCK_CHALLENGE_AFTER,
  installMock,
  resetMockState,
  setMockBackendMode,
  setMockCaptcha,
  setMockFault,
  setMockMathCaptcha,
  setMockTotpLocked
} from '@/api/mock'
import { createAppRouter } from '@/router'
import { pageNav } from '@/session/enter'
import * as storage from '@/session/storage'
import { useSessionStore } from '@/stores/session'
import { resetCaptchaLoaders } from '../captcha'
import LoginView from '../LoginView.vue'
import SelectTeamView from '../SelectTeamView.vue'

const opts = { timeout: 4000 }

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  installMock()
  resetMockState()
  // These flows predate the arithmetic question (its own suite is LoginCaptcha.test.ts).
  setMockMathCaptcha(false)
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_n: string, cb: () => unknown) => cb() } })
})
afterEach(() => {
  vi.restoreAllMocks()
  delete window.turnstile
  delete window.TencentCaptcha
  resetCaptchaLoaders()
  document.head.querySelectorAll('script').forEach((el) => el.remove())
})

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

  it('/console/ redirect: the hidden console is never a target; everyone lands on their dashboard', async () => {
    const assign = vi.spyOn(pageNav, 'assign').mockImplementation(() => {})
    const admin = await openLogin('?redirect=/console/admin/accounts')
    await submitLogin(admin.wrapper, 'admin@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(admin.router.currentRoute.value.path).toBe('/platform/dashboard'), opts)
    expect(assign).not.toHaveBeenCalled()
    admin.wrapper.unmount()

    localStorage.clear()
    setActivePinia(createPinia())
    assign.mockClear()
    const bob = await openLogin('?redirect=/console/admin/accounts')
    await submitLogin(bob.wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(bob.router.currentRoute.value.path).toBe('/dashboard'), opts)
    expect(assign).not.toHaveBeenCalled()
  })

  it('labels are bound to their inputs, which carry id, name and autocomplete', async () => {
    const { wrapper } = await openLogin()
    const email = wrapper.find('input[type="email"]')
    const password = wrapper.find('input[type="password"]')
    expect(email.attributes()).toMatchObject({ id: 'login-email', name: 'email', autocomplete: 'username' })
    expect(password.attributes()).toMatchObject({ id: 'login-password', name: 'password', autocomplete: 'current-password' })
    const labels = wrapper.findAll('label').map((l) => l.attributes('for'))
    expect(labels).toEqual(['login-email', 'login-password'])
  })

  it('no CAPTCHA script is requested unless a challenge is required', async () => {
    const { wrapper } = await openLogin()
    await submitLogin(wrapper, 'bob@gatex.dev', 'wrong-password')
    await vi.waitFor(() => expect(wrapper.text()).toContain('邮箱或密码错误'), opts)
    expect(wrapper.find('[data-testid="login-captcha"]').exists()).toBe(false)
    expect(document.head.querySelectorAll('script')).toHaveLength(0)
  })

  it('the route limiter 429 (no code, Retry-After) shows the wait in seconds', async () => {
    setMockFault({
      method: 'POST', path: '/gatex/auth/login', status: 429, times: 1,
      headers: { 'retry-after': '37' }, body: { error: 'rate limit exceeded', message: 'Too many requests, please try again later' }
    })
    const { wrapper } = await openLogin()
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(wrapper.text()).toContain('请求过于频繁，请 37 秒后再试'), opts)
    expect(localStorage.length).toBe(0)
  })

  it('multiple memberships go to /select-team keeping the redirect', async () => {
    const { wrapper, router } = await openLogin('?redirect=/usage')
    await submitLogin(wrapper, 'alice@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('select-team'), opts)
    expect(router.currentRoute.value.query.redirect).toBe('/usage')
  })
})

/** Push the mock past the failure threshold so the next login answers 403 GATEX_CHALLENGE_REQUIRED. */
async function exhaust(wrapper: ReturnType<typeof mount>, email: string) {
  for (let i = 0; i <= MOCK_CHALLENGE_AFTER; i++) {
    await submitLogin(wrapper, email, `wrong-${i}`)
    await vi.waitFor(() => expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeUndefined(), opts)
  }
}

describe('LoginView challenge (403 GATEX_CHALLENGE_REQUIRED)', () => {
  it('turnstile: loads the script only now, renders with the site key and resends with turnstile_token', async () => {
    setMockCaptcha({ provider: 'turnstile', site_key: '0x4AAAA-site' })
    const { wrapper, router } = await openLogin()
    await exhaust(wrapper, 'bob@gatex.dev')
    expect(document.head.querySelectorAll('script')).toHaveLength(0)

    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="turnstile-container"]').exists()).toBe(true), opts)
    expect(wrapper.text()).toContain('请先完成人机验证')
    const script = document.head.querySelector('script')!
    expect(script.src).toBe('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onGatexTurnstileLoad')

    // The SDK arrives: it renders into the container with the server's public site key.
    let solved: (token: string) => void = () => {}
    const api = {
      render: vi.fn((_el: HTMLElement, o: { sitekey: string; callback: (t: string) => void }) => ((solved = o.callback), 'w1')),
      reset: vi.fn(),
      remove: vi.fn()
    }
    window.turnstile = api
    window.onGatexTurnstileLoad!()
    await vi.waitFor(() => expect(api.render).toHaveBeenCalledTimes(1), opts)
    expect(api.render.mock.calls[0][1].sitekey).toBe('0x4AAAA-site')

    // Submitting before the widget is solved sends nothing.
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await flushPromises()
    expect(wrapper.text()).toContain('请先完成人机验证')
    expect(storage.readGatexSession()).toBeNull()

    // A rejected proof: upstream's reason is translated and the widget is reset (single-use token).
    solved('bogus-token')
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(wrapper.text()).toContain('人机验证未通过，请重试'), opts)
    expect(api.reset).toHaveBeenCalledWith('w1')

    solved(MOCK_CAPTCHA_PROOF)
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/dashboard'), opts)
    expect(storage.getAuthToken()).toBeTruthy()
  })

  it('tencent: opens the dialog with the app id and resends with ticket + randstr', async () => {
    setMockCaptcha({ provider: 'tencent', site_key: '190000001' })
    const shown: unknown[][] = []
    let result: Record<string, unknown> = { ret: 0, ticket: MOCK_CAPTCHA_PROOF, randstr: '@rs' }
    class FakeTencentCaptcha {
      private cb: (r: unknown) => void
      constructor(...args: unknown[]) {
        shown.push(args)
        this.cb = args[1] as (r: unknown) => void
      }
      show() {
        queueMicrotask(() => this.cb(result))
      }
      destroy() {}
    }
    window.TencentCaptcha = FakeTencentCaptcha as unknown as typeof window.TencentCaptcha
    const sent: Record<string, unknown>[] = []
    ;(globalThis as { __GATEX_MOCK_LOG__?: unknown[] }).__GATEX_MOCK_LOG__ = sent

    const { wrapper, router } = await openLogin()
    await exhaust(wrapper, 'bob@gatex.dev')
    expect(shown).toHaveLength(0)

    // The user closes the dialog (ret 2): nothing is sent, no error is shown.
    result = { ret: 2 }
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(shown).toHaveLength(1), opts)
    await vi.waitFor(() => expect(wrapper.find('button[type="submit"]').attributes('disabled')).toBeUndefined(), opts)
    expect(shown[0][0]).toBe('190000001')
    expect(storage.readGatexSession()).toBeNull()

    // A `trerror_` ticket (Tencent outage) is never sent as a proof.
    result = { ret: 0, ticket: 'trerror_1001', randstr: '@rs' }
    const before = sent.length
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(wrapper.text()).toContain('人机验证加载失败'), opts)
    expect(sent.length).toBe(before)

    result = { ret: 0, ticket: MOCK_CAPTCHA_PROOF, randstr: '@rs' }
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/dashboard'), opts)
    const last = sent.filter((r) => r.path === '/gatex/auth/login').pop()!
    expect(JSON.parse(last.body as string)).toEqual({
      email: 'bob@gatex.dev', password: 'gatex123', tencent_captcha_ticket: MOCK_CAPTCHA_PROOF, tencent_captcha_randstr: '@rs'
    })
    delete (globalThis as { __GATEX_MOCK_LOG__?: unknown[] }).__GATEX_MOCK_LOG__
  })

  it('none: shows the lockout message, loads no script, and a later attempt may pass', async () => {
    const { wrapper, router } = await openLogin()
    await exhaust(wrapper, 'bob@gatex.dev')
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(wrapper.text()).toContain('登录失败次数过多，该账号已被临时锁定'), opts)
    expect(document.head.querySelectorAll('script')).toHaveLength(0)
    expect(storage.readGatexSession()).toBeNull()

    // The window has passed on the server.
    resetMockState()
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/dashboard'), opts)
  })

  it('aliyun: reports the provider as unsupported and loads no script', async () => {
    setMockCaptcha({ provider: 'aliyun' })
    const { wrapper } = await openLogin()
    await exhaust(wrapper, 'bob@gatex.dev')
    await submitLogin(wrapper, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(wrapper.text()).toContain('本页面暂不支持该验证方式'), opts)
    expect(wrapper.text()).toContain('aliyun')
    expect(document.head.querySelectorAll('script')).toHaveLength(0)
    expect(storage.readGatexSession()).toBeNull()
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

  it('password-change branch: the backend reasons are translated (wrong old password, bad new password)', async () => {
    const { wrapper, session } = await openSelectTeam('newbie@gatex.dev')
    const inputs = wrapper.findAll('input[type="password"]')
    const fill = async (o: string, n: string) => {
      await inputs[0].setValue(o)
      await inputs[1].setValue(n)
      await inputs[2].setValue(n)
      await wrapper.find('form').trigger('submit')
    }
    await fill('not-the-temp-password', 'a-new-password')
    await vi.waitFor(() => expect(wrapper.text()).toContain('当前密码错误'), opts)
    // 8 characters but more than 72 bytes: only the server can tell (INVALID_PASSWORD).
    await fill('gatex123', '密'.repeat(25))
    await vi.waitFor(() => expect(wrapper.text()).toContain('新密码长度需为 8 至 72 字节'), opts)
    await fill('gatex123', 'gatex123')
    await vi.waitFor(() => expect(wrapper.text()).toContain('新密码不能与当前密码相同'), opts)
    expect(session.mustChangePassword).toBe(true)
    expect(storage.getAuthToken()).toBeNull()
  })

  it('PASSWORD_CHANGE_REQUIRED from select-team (flag not known at login) switches to the forced form', async () => {
    const { wrapper, session } = await openSelectTeam('alice@gatex.dev')
    setMockFault({
      method: 'POST', path: '/gatex/auth/select-team', status: 403, times: 1,
      body: { code: 403, message: 'password change required', reason: 'PASSWORD_CHANGE_REQUIRED' }
    })
    await wrapper.find('ul button').trigger('click')
    await vi.waitFor(() => expect(wrapper.findAll('input[type="password"]')).toHaveLength(3), opts)
    expect(session.mustChangePassword).toBe(true)
    expect(wrapper.text()).toContain('首次登录需先修改密码')
    expect(storage.readGatexSession()).not.toBeNull()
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
    // the platform administrator lands on the widest view of the dashboard
    await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/platform/dashboard'), opts)
    expect(storage.getUpstreamUser()!.role).toBe('admin')
  })

  it('TOTP_TOO_MANY_ATTEMPTS (429): stays on the code step with a clear message, session kept', async () => {
    const { wrapper, router } = await openSelectTeam('totp@gatex.dev')
    await wrapper.find('ul button').trigger('click')
    await vi.waitFor(() => expect(wrapper.find('input').exists()).toBe(true), opts)
    setMockTotpLocked(true)
    await wrapper.find('input').setValue('123456')
    await wrapper.findAll('button').find((b) => b.text() === '确认')!.trigger('click')
    await vi.waitFor(() => expect(wrapper.text()).toContain('验证码尝试次数过多，请稍后再试'), opts)
    expect(wrapper.find('input').exists()).toBe(true)
    expect(router.currentRoute.value.name).toBe('select-team')
    expect(localStorage.getItem('gatex:session')).toBeTruthy()
    expect(storage.getAuthToken()).toBeNull()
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

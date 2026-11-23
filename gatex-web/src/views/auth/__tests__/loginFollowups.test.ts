import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MOCK_CHALLENGE_AFTER, installMock, resetMockState, setMockCaptcha, setMockFault, setMockLatency, setMockMathCaptcha } from '@/api/mock'
import { createAppRouter } from '@/router'
import { resetCaptchaLoaders } from '../captcha'
import LoginView from '../LoginView.vue'

const opts = { timeout: 4000 }

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  installMock()
  resetMockState()
  // These flows are about the countdown and the provider challenges, not the arithmetic question (its own suite).
  setMockMathCaptcha(false)
  setMockLatency(0)
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_n: string, cb: () => unknown) => cb() } })
})
afterEach(() => {
  vi.useRealTimers()
  delete window.turnstile
  delete window.TencentCaptcha
  resetCaptchaLoaders()
  document.head.querySelectorAll('script').forEach((el) => el.remove())
})

async function openLogin() {
  const router = createAppRouter(createMemoryHistory())
  await router.push('/login')
  return mount(LoginView, { global: { plugins: [router] } })
}

async function submit(wrapper: ReturnType<typeof mount>, email = 'bob@gatex.dev', password = 'wrong-password') {
  await wrapper.find('input[type="email"]').setValue(email)
  await wrapper.find('input[type="password"]').setValue(password)
  await wrapper.find('form').trigger('submit')
}

const button = (w: ReturnType<typeof mount>) => w.find('[data-test=login-submit]')

describe('login 429 countdown', () => {
  const throttle = (retry: { headers?: Record<string, string>; metadata?: Record<string, string> }) =>
    setMockFault({
      method: 'POST',
      path: '/gatex/auth/login',
      status: 429,
      headers: retry.headers,
      body: { code: 429, message: 'too many attempts, please try again later', reason: 'GATEX_TOO_MANY_ATTEMPTS', ...(retry.metadata ? { metadata: retry.metadata } : {}) },
      times: 1
    })

  it('keeps the button disabled and counts down from Retry-After; the message stays; a new attempt is possible afterwards', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    throttle({ headers: { 'retry-after': '3' } })
    const w = await openLogin()
    await submit(w)
    await vi.waitFor(() => expect(button(w).text()).toBe('3 秒后可重试'), opts)
    expect(button(w).attributes('disabled')).toBeDefined()
    expect(w.text()).toContain('尝试次数过多，请稍后再试')

    // Submitting while the countdown runs sends nothing.
    const sent: unknown[] = []
    ;(globalThis as { __GATEX_MOCK_LOG__?: unknown[] }).__GATEX_MOCK_LOG__ = sent
    await w.find('form').trigger('submit')
    expect(sent).toHaveLength(0)

    vi.advanceTimersByTime(1000)
    await flushPromises()
    expect(button(w).text()).toBe('2 秒后可重试')
    vi.advanceTimersByTime(2000)
    await flushPromises()
    expect(button(w).text()).toBe('登录')
    expect(button(w).attributes('disabled')).toBeUndefined()
    delete (globalThis as { __GATEX_MOCK_LOG__?: unknown[] }).__GATEX_MOCK_LOG__
  })

  it('falls back to metadata.retry_after_seconds when there is no header', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    throttle({ metadata: { retry_after_seconds: '7' } })
    const w = await openLogin()
    await submit(w)
    await vi.waitFor(() => expect(button(w).text()).toBe('7 秒后可重试'), opts)
    vi.advanceTimersByTime(7000)
    await flushPromises()
    expect(button(w).attributes('disabled')).toBeUndefined()
  })

  it('past a minute the countdown reads minutes and seconds', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    throttle({ headers: { 'retry-after': '896' } })
    const w = await openLogin()
    await submit(w)
    await vi.waitFor(() => expect(button(w).text()).toBe('14 分 56 秒后可重试'), opts)
    vi.advanceTimersByTime(837000)
    await flushPromises()
    expect(button(w).text()).toBe('59 秒后可重试')
    w.unmount()
  })

  it('the remaining time comes from a deadline: a tab that slept through the wait is released at its next tick', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    throttle({ headers: { 'retry-after': '120' } })
    const w = await openLogin()
    await submit(w)
    await vi.waitFor(() => expect(button(w).text()).toBe('2 分 0 秒后可重试'), opts)
    // The tab is frozen for 90 s: Date moves on but no interval fired.
    vi.setSystemTime(Date.now() + 90_000)
    vi.advanceTimersByTime(1000) // one tick (and one more second of the fake clock)
    await flushPromises()
    expect(button(w).text()).toBe('29 秒后可重试')
    // Frozen again past the deadline: the next tick ends the wait at once.
    vi.setSystemTime(Date.now() + 600_000)
    vi.advanceTimersByTime(1000)
    await flushPromises()
    expect(button(w).attributes('disabled')).toBeUndefined()
  })

  it('a wait longer than an hour is shown and enforced as one hour', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    throttle({ headers: { 'retry-after': '90000' } })
    const w = await openLogin()
    await submit(w)
    await vi.waitFor(() => expect(button(w).text()).toBe('60 分 0 秒后可重试'), opts)
    vi.advanceTimersByTime(3_600_000)
    await flushPromises()
    expect(button(w).attributes('disabled')).toBeUndefined()
  })

  it('typing another e-mail ends the per-email lockout, but not the route limiter\'s wait', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    throttle({ headers: { 'retry-after': '600' } })
    const w = await openLogin()
    await submit(w)
    await vi.waitFor(() => expect(button(w).text()).toBe('10 分 0 秒后可重试'), opts)
    await w.find('input[type="email"]').setValue('carol@gatex.dev')
    await flushPromises()
    expect(button(w).text()).toBe('登录')
    expect(button(w).attributes('disabled')).toBeUndefined()

    // The per-IP route limiter answers {error, message} without a reason: it follows the address, not the e-mail.
    setMockFault({ method: 'POST', path: '/gatex/auth/login', status: 429, headers: { 'retry-after': '600' }, body: { error: 'rate limit exceeded', message: 'rate limit exceeded' }, times: 1 })
    await submit(w, 'carol@gatex.dev')
    await vi.waitFor(() => expect(button(w).text()).toBe('10 分 0 秒后可重试'), opts)
    await w.find('input[type="email"]').setValue('dave@gatex.dev')
    await flushPromises()
    expect(button(w).text()).toBe('10 分 0 秒后可重试')
    expect(button(w).attributes('disabled')).toBeDefined()
  })

  it('a 429 without any retry hint just shows the message (no countdown)', async () => {
    throttle({})
    const w = await openLogin()
    await submit(w)
    await vi.waitFor(() => expect(w.text()).toContain('尝试次数过多，请稍后再试'), opts)
    expect(button(w).text()).toBe('登录')
    expect(button(w).attributes('disabled')).toBeUndefined()
  })

  it('the timer is cleared when the page goes away', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    throttle({ headers: { 'retry-after': '30' } })
    const w = await openLogin()
    await submit(w)
    await vi.waitFor(() => expect(button(w).text()).toBe('30 秒后可重试'), opts)
    w.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Tencent region', () => {
  const challengeThenSolve = async (region?: string) => {
    setMockCaptcha({ provider: 'tencent', site_key: '190000001', ...(region ? { region } : {}) })
    const w = await openLogin()
    // The attempt after the threshold answers 403 GATEX_CHALLENGE_REQUIRED; the next one opens the SDK.
    for (let i = 0; i <= MOCK_CHALLENGE_AFTER; i++) {
      await submit(w, 'bob@gatex.dev', `wrong-${i}`)
      await vi.waitFor(() => expect(button(w).attributes('disabled')).toBeUndefined(), opts)
    }
    await submit(w, 'bob@gatex.dev', 'gatex123')
    await vi.waitFor(() => expect(document.head.querySelectorAll('script').length).toBeGreaterThan(0), opts)
    return [...document.head.querySelectorAll('script')].map((s) => s.src)
  }

  it('the region of the challenge body picks the SDK the loader injects (intl)', async () => {
    expect(await challengeThenSolve('intl')).toEqual(['https://ca.turing.captcha.qcloud.com/TJNCaptcha-global.js'])
  })

  it('cn uses the mainland SDK', async () => {
    expect(await challengeThenSolve('cn')).toEqual(['https://turing.captcha.qcloud.com/TJCaptcha.js'])
  })

  it('an absent region defaults to the mainland SDK', async () => {
    expect(await challengeThenSolve()).toEqual(['https://turing.captcha.qcloud.com/TJCaptcha.js'])
  })
})

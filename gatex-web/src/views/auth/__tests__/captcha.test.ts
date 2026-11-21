import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadTencentCaptcha, loadTurnstile, resetCaptchaLoaders, runTencentCaptcha } from '../captcha'
import LoginCaptcha from '../LoginCaptcha.vue'

const scripts = () => [...document.head.querySelectorAll('script')]

afterEach(() => {
  delete window.turnstile
  delete window.TencentCaptcha
  resetCaptchaLoaders()
  scripts().forEach((el) => el.remove())
})

describe('captcha script loading', () => {
  it('turnstile: a failed script tag is removed, and a retry injects exactly one new tag', async () => {
    const first = loadTurnstile()
    expect(scripts()).toHaveLength(1)
    const tag = scripts()[0]
    tag.onerror!(new Event('error'))
    await expect(first).rejects.toThrow('Failed to load Turnstile')
    expect(scripts()).toHaveLength(0)
    expect(tag.isConnected).toBe(false)

    const second = loadTurnstile()
    expect(scripts()).toHaveLength(1)
    expect(scripts()[0]).not.toBe(tag)
    const api = { render: vi.fn(), reset: vi.fn(), remove: vi.fn() }
    window.turnstile = api
    window.onGatexTurnstileLoad!()
    await expect(second).resolves.toBe(api)
  })

  it('tencent: a failed script tag is removed, and a retry injects exactly one new tag', async () => {
    const first = loadTencentCaptcha('cn')
    const tag = scripts()[0]
    expect(tag.src).toBe('https://turing.captcha.qcloud.com/TJCaptcha.js')
    tag.onerror!(new Event('error'))
    await expect(first).rejects.toThrow('Failed to load Tencent Captcha')
    expect(scripts()).toHaveLength(0)
    void loadTencentCaptcha('cn').catch(() => {})
    expect(scripts()).toHaveLength(1)
  })
})

describe('tencent dialog lifetime', () => {
  function fakeSdk() {
    const instances: { destroyed: number; cb: (r: unknown) => void }[] = []
    class Fake {
      private rec: { destroyed: number; cb: (r: unknown) => void }
      constructor(...args: unknown[]) {
        this.rec = { destroyed: 0, cb: args[1] as (r: unknown) => void }
        instances.push(this.rec)
      }
      show() {}
      destroy() {
        this.rec.destroyed++
      }
    }
    window.TencentCaptcha = Fake as unknown as typeof window.TencentCaptcha
    return instances
  }

  it('unmounting the login captcha destroys an open dialog; its promise resolves null', async () => {
    const instances = fakeSdk()
    const w = mount(LoginCaptcha, { props: { challenge: { provider: 'tencent', site_key: '190000001' } } })
    const pending = (w.vm as unknown as { verifyTencent: () => Promise<unknown> }).verifyTencent()
    await vi.waitFor(() => expect(instances).toHaveLength(1))
    expect(instances[0].destroyed).toBe(0)
    w.unmount()
    expect(instances[0].destroyed).toBe(1)
    await expect(pending).resolves.toBeNull()
    // a late SDK callback after the page is gone changes nothing
    instances[0].cb({ ret: 0, ticket: 't', randstr: 'r' })
    expect(instances[0].destroyed).toBe(1)
  })

  it('a new verification destroys a dialog that is still open', async () => {
    const instances = fakeSdk()
    const first = runTencentCaptcha('190000001', 'cn', null)
    await vi.waitFor(() => expect(instances).toHaveLength(1))
    const second = runTencentCaptcha('190000001', 'cn', null)
    await vi.waitFor(() => expect(instances).toHaveLength(2))
    expect(instances[0].destroyed).toBe(1)
    await expect(first).resolves.toBeNull()
    instances[1].cb({ ret: 0, ticket: 't', randstr: 'r' })
    await expect(second).resolves.toEqual({ ticket: 't', randstr: 'r' })
  })
})

/**
 * Loaders for the CAPTCHA SDKs of the login challenge. Same approach as upstream
 * (frontend/src/components/TurnstileWidget.vue, frontend/src/utils/tencentCaptcha.ts): the script is
 * injected only when a challenge is actually required. Both hosts are in the server's CSP
 * (backend/internal/config/config.go DefaultCSPPolicy; server/middleware/security_headers.go).
 */

export interface TurnstileAPI {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string
      callback: (token: string) => void
      'expired-callback'?: () => void
      'error-callback'?: () => void
      theme?: 'light' | 'dark' | 'auto'
      size?: 'normal' | 'compact' | 'flexible'
    }
  ) => string
  reset: (widgetId?: string) => void
  remove: (widgetId?: string) => void
}

export interface TencentCaptchaResult {
  /** 0 = passed, 2 = closed by the user. */
  ret: number
  ticket?: string | null
  randstr?: string | null
  errorCode?: number
}

interface TencentCaptchaInstance {
  show(): void
  destroy(): void
}

/** Mainland site: (appId, callback, options). International site: (container, appId, callback, options). */
type TencentCaptchaConstructor = new (...args: unknown[]) => TencentCaptchaInstance

export type TencentRegion = 'cn' | 'intl'

declare global {
  interface Window {
    turnstile?: TurnstileAPI
    onGatexTurnstileLoad?: () => void
    TencentCaptcha?: TencentCaptchaConstructor
    TCaptchaGlobal?: boolean
  }
}

const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onGatexTurnstileLoad'
const TENCENT_SRC: Record<TencentRegion, string> = {
  cn: 'https://turing.captcha.qcloud.com/TJCaptcha.js',
  intl: 'https://ca.turing.captcha.qcloud.com/TJNCaptcha-global.js'
}

function inject(src: string, onError: () => void, onLoad?: () => void): void {
  const script = document.createElement('script')
  script.src = src
  script.async = true
  // A failed tag is removed, so a retry injects exactly one fresh tag.
  script.onerror = () => {
    script.remove()
    onError()
  }
  if (onLoad) script.onload = onLoad
  document.head.appendChild(script)
}

let turnstilePromise: Promise<TurnstileAPI> | null = null

export function loadTurnstile(): Promise<TurnstileAPI> {
  if (window.turnstile) return Promise.resolve(window.turnstile)
  if (turnstilePromise) return turnstilePromise
  turnstilePromise = new Promise<TurnstileAPI>((resolve, reject) => {
    const fail = () => {
      turnstilePromise = null
      reject(new Error('Failed to load Turnstile'))
    }
    window.onGatexTurnstileLoad = () => (window.turnstile ? resolve(window.turnstile) : fail())
    inject(TURNSTILE_SRC, fail)
  })
  return turnstilePromise
}

export const normalizeTencentRegion = (value: unknown): TencentRegion => (value === 'intl' ? 'intl' : 'cn')

let tencentPromise: Promise<TencentCaptchaConstructor> | null = null
let tencentRegion: TencentRegion | null = null

/** The two sites register the same global with incompatible constructors; one page can hold only one. */
export function loadTencentCaptcha(region: TencentRegion): Promise<TencentCaptchaConstructor> {
  const globalRegion: TencentRegion | null = window.TencentCaptcha ? (window.TCaptchaGlobal === true ? 'intl' : 'cn') : null
  if (window.TencentCaptcha && globalRegion === region) return Promise.resolve(window.TencentCaptcha)
  if (window.TencentCaptcha || (tencentRegion !== null && tencentRegion !== region)) {
    return Promise.reject(new Error('Tencent Captcha region changed; reload the page'))
  }
  if (tencentPromise) return tencentPromise
  tencentRegion = region
  tencentPromise = new Promise<TencentCaptchaConstructor>((resolve, reject) => {
    const fail = () => {
      tencentPromise = null
      tencentRegion = null
      reject(new Error('Failed to load Tencent Captcha'))
    }
    inject(TENCENT_SRC[region], fail, () => (window.TencentCaptcha ? resolve(window.TencentCaptcha) : fail()))
  })
  return tencentPromise
}

/**
 * Run one Tencent verification. Resolves the proof, or null when the user closed the dialog;
 * rejects when the SDK fails. `container` is required by the international site (checkbox host).
 */
export async function runTencentCaptcha(
  appId: string,
  region: TencentRegion,
  container: HTMLElement | null
): Promise<{ ticket: string; randstr: string } | null> {
  const TencentCaptcha = await loadTencentCaptcha(region)
  cancelTencentCaptcha()
  return new Promise((resolve, reject) => {
    let instance: TencentCaptchaInstance | null = null
    let settled = false
    const destroy = (): void => {
      try {
        instance?.destroy()
      } catch {
        // ignore
      }
    }
    const cancel = (): void => {
      if (settled) return
      settled = true
      destroy()
      resolve(null)
    }
    const done = (result: TencentCaptchaResult): void => {
      if (settled) return
      settled = true
      if (cancelActive === cancel) cancelActive = null
      destroy()
      if (result.ret === 2) return resolve(null)
      const ticket = result.ticket?.trim() || ''
      const randstr = result.randstr?.trim() || ''
      // `trerror_` tickets are issued when Tencent's own service is down: never send them as a proof.
      if (result.ret !== 0 || !ticket || !randstr || ticket.startsWith('trerror_') || result.errorCode !== undefined) {
        return reject(new Error('Tencent Captcha verification failed'))
      }
      resolve({ ticket, randstr })
    }
    try {
      const options = { userLanguage: 'zh-cn' }
      if (region === 'intl') {
        if (!container) throw new Error('Tencent Captcha container is unavailable')
        instance = new TencentCaptcha(container, appId, done, { ...options, enableAutoCheck: false, type: 'popup' })
      } else {
        instance = new TencentCaptcha(appId, done, options)
      }
      cancelActive = cancel
      instance.show()
    } catch (e) {
      settled = true
      if (cancelActive === cancel) cancelActive = null
      destroy()
      reject(e)
    }
  })
}

let cancelActive: (() => void) | null = null

/** Destroy an open Tencent dialog (the page that asked for it is going away); its promise resolves null. */
export function cancelTencentCaptcha(): void {
  const cancel = cancelActive
  cancelActive = null
  cancel?.()
}

/** Test helper: forget cached loaders. */
export function resetCaptchaLoaders(): void {
  cancelActive = null
  turnstilePromise = null
  tencentPromise = null
  tencentRegion = null
}

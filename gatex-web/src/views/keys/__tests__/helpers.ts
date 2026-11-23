import { vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { Component } from 'vue'
import { http } from '@/api/http'
import { installMock, mockInFlight, resetMockState, setMockLatency } from '@/api/mock'
import { useSessionStore } from '@/stores/session'

/** Poll until `fn` is true (condition based, no fixed sleeps). */
export const waitFor = (fn: () => boolean, timeout = 8000): Promise<void> => {
  const where = new Error('condition not met').stack
  return vi.waitFor(
    () => {
      if (!fn()) throw new Error(`condition not met\n${where}`)
    },
    { timeout, interval: 5 }
  )
}

/**
 * Every request sent so far has been answered, and the code that awaited the answer has run.
 *
 * `captureRequests` records a request when it is SENT; the mock answers on a later timer. "The request was
 * recorded" therefore says nothing about its effect, and `flushPromises()` does not wait for a timer. A test
 * that asserts an effect waits for the effect itself (the toast, the row, the closed dialog); a test whose
 * point is that NOTHING changes after the answer has nothing to wait for, and waits for this instead.
 */
export async function answered(): Promise<void> {
  do {
    await waitFor(() => mockInFlight() === 0)
    // a macrotask later: the awaiting code and the renders it caused have run (it may have sent a follow-up)
    await new Promise((r) => setTimeout(r, 0))
  } while (mockInFlight() > 0)
}

/** Fresh pinia + mock backend (latency 0), logged in as `email` inside membership `index`. */
export async function loginAs(email: string, index = 0, opts: { reset?: boolean } = {}) {
  localStorage.clear()
  if (opts.reset !== false) resetMockState()
  installMock()
  setMockLatency(0)
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_n: string, cb: () => unknown) => cb() } })
  const pinia = createPinia()
  setActivePinia(pinia)
  const s = useSessionStore()
  await s.login(email, 'gatex123')
  await s.selectTeam(s.memberships[index].member_id)
  return { pinia, session: s }
}

export async function makeRouter(component: Component, path: string, url = path) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path, component }, { path: '/keys', component: { template: '<i/>' } }] })
  await router.push(url)
  await router.isReady()
  return router
}

export interface Captured {
  method: string
  url: string
  params: Record<string, unknown>
  body: Record<string, unknown> | null
  signal?: AbortSignal
  headers: Record<string, string>
}

/** Record every request that goes through the shared axios instance. */
export function captureRequests() {
  const calls: Captured[] = []
  const id = http.interceptors.request.use((config) => {
    let body: Record<string, unknown> | null = null
    if (typeof config.data === 'string') body = JSON.parse(config.data)
    else if (config.data && typeof config.data === 'object') body = config.data as Record<string, unknown>
    const h = config.headers as unknown as { get?: (n: string) => unknown } | undefined
    const headers: Record<string, string> = {}
    const key = h?.get?.('Idempotency-Key')
    if (typeof key === 'string') headers['Idempotency-Key'] = key
    calls.push({ method: String(config.method).toUpperCase(), url: String(config.url), params: { ...(config.params ?? {}) }, body, signal: config.signal as AbortSignal | undefined, headers })
    return config
  })
  return {
    calls,
    where: (method: string, urlPart: string) => calls.filter((c) => c.method === method && c.url.includes(urlPart)),
    stop: () => http.interceptors.request.eject(id)
  }
}

export function spyConsole() {
  const spies = (['log', 'debug', 'info', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
  return {
    /** True when any console call received something shaped like a key value. */
    leaked: () => /sk-[a-z0-9]{20}/.test(JSON.stringify(spies.map((s) => s.mock.calls))),
    restore: () => spies.forEach((s) => s.mockRestore())
  }
}

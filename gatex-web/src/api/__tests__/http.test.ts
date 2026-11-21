import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { http, setHttpHooks } from '../http'
import * as storage from '@/session/storage'
import { getEpoch, useSessionStore } from '@/stores/session'

type Reply = { status?: number; data?: unknown }
type Handler = (config: InternalAxiosRequestConfig) => Reply
const ok = (data: unknown): Reply => ({ status: 200, data: { code: 0, message: 'success', data } })
const fail = (status: number, extra: Record<string, unknown> = {}): Reply => ({ status, data: { code: status, message: `e${status}`, ...extra } })

const calls: string[] = []
let handlers: Record<string, Handler> = {}

const adapter: AxiosAdapter = async (config) => {
  const key = `${String(config.method).toUpperCase()} ${String(config.url).replace(/^\/api\/v1/, '').split('?')[0]}`
  calls.push(key)
  const h = handlers[key]
  const reply = h ? h(config) : fail(404)
  const response = { data: reply.data, status: reply.status ?? 200, statusText: '', headers: {}, config }
  if (response.status >= 400) throw new AxiosError('x', String(response.status), config, null, response)
  return response
}

const bearer = (c: InternalAxiosRequestConfig) => String(c.headers.Authorization ?? '')
const count = (k: string) => calls.filter((c) => c === k).length
const pair = (a: string, r: string) => ({ access_token: a, refresh_token: r, expires_in: 3600, token_type: 'Bearer' })

let epoch = 0
const hooks = {
  getEpoch: vi.fn(() => epoch),
  onGatexSessionInvalid: vi.fn(),
  recoverUpstreamSession: vi.fn(async () => false),
  onUpstreamSessionLost: vi.fn()
}

function seedSession() {
  storage.writeUpstreamSession({ access_token: 'old', refresh_token: 'r1', expires_in: 3600 }, { id: 5, role: 'user' })
  storage.writeMember({ member_id: 9, role: 'team_member', team: { id: 1, code: 'c', name: 'n', path: '/1/' }, native_user_id: 5 })
  storage.writeGatexSession({
    session_token: 'gxs_1',
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user: { id: 1, email: 'a@b', display_name: 'A', must_change_password: false },
    memberships: []
  })
}

beforeEach(() => {
  localStorage.clear()
  calls.length = 0
  epoch = 0
  handlers = {}
  Object.values(hooks).forEach((h) => h.mockClear())
  hooks.getEpoch.mockImplementation(() => epoch)
  hooks.recoverUpstreamSession.mockImplementation(async () => false)
  http.defaults.adapter = adapter
  axios.defaults.adapter = adapter
  // Web Locks present so tokenRefresh.ts does not assume an uncoordinated peer (30 s wait on 4xx).
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_n: string, cb: () => unknown) => cb() } })
  setHttpHooks(hooks)
  setActivePinia(createPinia())
  seedSession()
})

afterEach(() => {
  Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
})

describe('http envelope', () => {
  it('unwraps code 0 and rejects other codes with the structured shape', async () => {
    handlers['GET /a'] = () => ok({ v: 1 })
    handlers['GET /b'] = () => ({ status: 200, data: { code: 1001, message: 'nope', reason: 'R', metadata: { k: 1 } } })
    expect((await http.get('/a')).data).toEqual({ v: 1 })
    await expect(http.get('/b')).rejects.toEqual({ status: 200, code: 1001, message: 'nope', reason: 'R', metadata: { k: 1 } })
  })

  it('uses the gxs token for /gatex/auth/* and the upstream token elsewhere', async () => {
    const seen: Record<string, string> = {}
    handlers['GET /gatex/auth/me'] = (c) => (seen.gxs = bearer(c), ok({}))
    handlers['GET /gatex/team/context'] = (c) => (seen.jwt = bearer(c), ok({}))
    handlers['POST /gatex/auth/login'] = (c) => (seen.login = bearer(c), ok({}))
    await http.get('/gatex/auth/me')
    await http.get('/gatex/team/context')
    await http.post('/gatex/auth/login', {})
    expect(seen).toEqual({ gxs: 'Bearer gxs_1', jwt: 'Bearer old', login: '' })
  })
})

describe('401 handling', () => {
  it('refreshes once and retries the request once', async () => {
    handlers['GET /keys'] = (c) => (bearer(c) === 'Bearer old' ? fail(401) : ok({ items: [] }))
    handlers['POST /auth/refresh'] = () => ok(pair('new', 'r2'))
    const res = await http.get('/keys')
    expect(res.data).toEqual({ items: [] })
    expect(count('GET /keys')).toBe(2)
    expect(count('POST /auth/refresh')).toBe(1)
    expect(storage.getAuthToken()).toBe('new')
    expect(storage.getRefreshToken()).toBe('r2')
  })

  it('does not retry a second time when the retry is also 401', async () => {
    handlers['GET /keys'] = () => fail(401)
    handlers['POST /auth/refresh'] = () => ok(pair('new', 'r2'))
    await expect(http.get('/keys')).rejects.toMatchObject({ status: 401 })
    expect(count('GET /keys')).toBe(2)
    expect(count('POST /auth/refresh')).toBe(1)
    expect(hooks.recoverUpstreamSession).not.toHaveBeenCalled()
  })

  it('keeps the session when refresh fails with a 5xx', async () => {
    handlers['GET /keys'] = () => fail(401)
    handlers['POST /auth/refresh'] = () => fail(503)
    await expect(http.get('/keys')).rejects.toMatchObject({ code: 'TOKEN_REFRESH_UNAVAILABLE', status: 503 })
    expect(storage.getRefreshToken()).toBe('r1')
    expect(hooks.recoverUpstreamSession).not.toHaveBeenCalled()
    expect(hooks.onUpstreamSessionLost).not.toHaveBeenCalled()
  })

  it('keeps the session when refresh is rate limited (429)', async () => {
    handlers['GET /keys'] = () => fail(401)
    handlers['POST /auth/refresh'] = () => fail(429)
    await expect(http.get('/keys')).rejects.toMatchObject({ code: 'TOKEN_REFRESH_UNAVAILABLE' })
    expect(storage.getAuthToken()).toBe('old')
  })

  it('refresh 4xx: silently re-selects the team and retries the request', async () => {
    setHttpHooks({ ...hooks, getEpoch, recoverUpstreamSession: () => useSessionStore().recoverUpstreamSession() })
    handlers['GET /keys'] = (c) => (bearer(c) === 'Bearer fresh' ? ok({ ok: true }) : fail(401))
    handlers['POST /auth/refresh'] = () => fail(401)
    handlers['POST /gatex/auth/select-team'] = (c) => {
      expect(JSON.parse(c.data)).toEqual({ member_id: 9 })
      return ok({ ...pair('fresh', 'r9'), user: { id: 5, role: 'user' }, member: { id: 9, role: 'team_member', status: 'active' }, team: { id: 1, code: 'c', name: 'n', path: '/1/' } })
    }
    handlers['GET /auth/me'] = (c) => (expect(bearer(c)).toBe('Bearer fresh'), ok({ id: 5, role: 'user', run_mode: 'standard' }))
    const res = await http.get('/keys')
    expect(res.data).toEqual({ ok: true })
    expect(count('POST /gatex/auth/select-team')).toBe(1)
    expect(storage.getAuthToken()).toBe('fresh')
    expect(storage.getRefreshToken()).toBe('r9')
    expect(storage.getUpstreamUser()).toEqual({ id: 5, role: 'user' })
    expect(hooks.onUpstreamSessionLost).not.toHaveBeenCalled()
  })

  it('refresh 4xx and silent re-select fails: clears upstream keys and falls back to /select-team', async () => {
    setHttpHooks({ ...hooks, getEpoch, recoverUpstreamSession: () => useSessionStore().recoverUpstreamSession() })
    handlers['GET /keys'] = () => fail(401)
    handlers['POST /auth/refresh'] = () => fail(400)
    handlers['POST /gatex/auth/select-team'] = () => fail(409, { reason: 'GATEX_BACKEND_MODE' })
    await expect(http.get('/keys')).rejects.toMatchObject({ code: 'TOKEN_REFRESH_FAILED' })
    expect(count('POST /gatex/auth/select-team')).toBe(1)
    expect(hooks.onUpstreamSessionLost).toHaveBeenCalledTimes(1)
    expect(storage.getAuthToken()).toBeNull()
    expect(storage.getRefreshToken()).toBeNull()
    expect(storage.getGatexSessionToken()).toBe('gxs_1')
  })

  it('401 from /gatex/auth/* invalidates the GateX session without refreshing', async () => {
    handlers['GET /gatex/auth/memberships'] = () => fail(401)
    await expect(http.get('/gatex/auth/memberships')).rejects.toMatchObject({ status: 401 })
    expect(hooks.onGatexSessionInvalid).toHaveBeenCalledTimes(1)
    expect(count('POST /auth/refresh')).toBe(0)
  })

  it('does not invalidate the session for a failed login or a TOTP prompt', async () => {
    handlers['POST /gatex/auth/login'] = () => fail(401, { reason: 'INVALID_CREDENTIALS' })
    handlers['POST /gatex/auth/select-team'] = () => fail(401, { reason: 'TOTP_REQUIRED' })
    await expect(http.post('/gatex/auth/login', {})).rejects.toMatchObject({ reason: 'INVALID_CREDENTIALS' })
    await expect(http.post('/gatex/auth/select-team', {})).rejects.toMatchObject({ reason: 'TOTP_REQUIRED' })
    expect(hooks.onGatexSessionInvalid).not.toHaveBeenCalled()
  })

  it('anonymous 401 (no tokens at all) goes straight to the upstream-lost handler without refreshing', async () => {
    localStorage.clear()
    handlers['GET /keys'] = () => fail(401)
    await expect(http.get('/keys')).rejects.toMatchObject({ code: 'TOKEN_REFRESH_FAILED' })
    expect(count('POST /auth/refresh')).toBe(0)
    expect(hooks.onUpstreamSessionLost).toHaveBeenCalledTimes(1)
  })
})

describe('concurrent 401s share one recovery', () => {
  const selectTeamOk = () =>
    ok({ ...pair('fresh', 'r9'), user: { id: 5, role: 'user' }, member: { id: 9, role: 'team_member', status: 'active' }, team: { id: 1, code: 'c', name: 'n', path: '/1/' } })

  beforeEach(() => {
    setHttpHooks({ ...hooks, getEpoch, recoverUpstreamSession: () => useSessionStore().recoverUpstreamSession() })
    handlers['GET /keys'] = (c) => (bearer(c) === 'Bearer fresh' ? ok({ ok: true }) : fail(401))
    handlers['POST /auth/refresh'] = () => fail(401)
    handlers['POST /gatex/auth/select-team'] = selectTeamOk
    handlers['GET /auth/me'] = () => ok({ id: 5, role: 'user' })
  })

  it('N parallel 401s: one refresh, one select-team, N successes', async () => {
    const results = await Promise.allSettled([http.get('/keys'), http.get('/keys'), http.get('/keys'), http.get('/keys')])
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled'])
    expect(count('POST /auth/refresh')).toBe(1)
    expect(count('POST /gatex/auth/select-team')).toBe(1)
    expect(hooks.onUpstreamSessionLost).not.toHaveBeenCalled()
  })

  it('a request of an older epoch (team switched meanwhile) is rejected and never retried', async () => {
    handlers['GET /slow'] = () => {
      // The user switches team while this request is in flight.
      storage.writeMember({ member_id: 10, role: 'team_member', team: { id: 2, code: 'd', name: 'm', path: '/1/2/' }, native_user_id: 6 })
      storage.writeUpstreamSession({ access_token: 'teamB', refresh_token: 'rB', expires_in: 3600 }, { id: 6, role: 'user' })
      useSessionStore().resync()
      return fail(401)
    }
    await expect(http.get('/slow')).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' })
    expect(count('GET /slow')).toBe(1)
    expect(count('POST /auth/refresh')).toBe(0)
    expect(count('POST /gatex/auth/select-team')).toBe(0)
    expect(storage.getAuthToken()).toBe('teamB')
  })

  it('requests started before logout trigger no recovery afterwards', async () => {
    handlers['GET /slow'] = () => {
      useSessionStore().clearLocal()
      return fail(401)
    }
    await expect(http.get('/slow')).rejects.toMatchObject({ code: 'AUTH_SESSION_CHANGED' })
    expect(count('POST /auth/refresh')).toBe(0)
    expect(count('POST /gatex/auth/select-team')).toBe(0)
    expect(hooks.onUpstreamSessionLost).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
  })

  it('a logout during the silent re-select discards its result', async () => {
    handlers['POST /gatex/auth/select-team'] = () => {
      useSessionStore().clearLocal()
      return selectTeamOk()
    }
    await expect(http.get('/keys')).rejects.toBeTruthy()
    expect(storage.getAuthToken()).toBeNull()
    expect(storage.readGatexSession()).toBeNull()
  })
})

describe('request routing and responses', () => {
  it('matches /gatex/auth/ on the URL path only, not in the query', async () => {
    const seen: Record<string, string> = {}
    handlers['GET /keys'] = (c) => (seen.keys = bearer(c), ok({}))
    handlers['GET /gatex/auth/me'] = (c) => (seen.me = bearer(c), ok({}))
    await http.get('/keys', { params: { next: '/gatex/auth/me' } })
    await http.get('/keys?next=/gatex/auth/me#/gatex/auth/')
    await http.get('/api/v1/gatex/auth/me')
    expect(seen).toEqual({ keys: 'Bearer old', me: 'Bearer gxs_1' })
  })

  it('a 401 on a non-auth URL carrying the auth prefix in its query does not invalidate the GateX session', async () => {
    handlers['GET /keys'] = () => fail(401)
    handlers['POST /auth/refresh'] = () => fail(503)
    await expect(http.get('/keys?x=/gatex/auth/y')).rejects.toBeTruthy()
    expect(hooks.onGatexSessionInvalid).not.toHaveBeenCalled()
  })

  it('rejects a 200 response with a non-JSON body', async () => {
    handlers['GET /page'] = () => ({ status: 200, data: '<html>spa fallback</html>' })
    await expect(http.get('/page')).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 })
  })

  it('TOTP_INVALID with HTTP 401 does not invalidate the session either', async () => {
    handlers['POST /gatex/auth/select-team'] = () => fail(401, { reason: 'TOTP_INVALID' })
    await expect(http.post('/gatex/auth/select-team', {})).rejects.toMatchObject({ reason: 'TOTP_INVALID' })
    expect(hooks.onGatexSessionInvalid).not.toHaveBeenCalled()
  })

  it('uses translated fallbacks when the backend sends no message', async () => {
    handlers['GET /a'] = () => ({ status: 500, data: { code: 500 } })
    await expect(http.get('/a')).rejects.toMatchObject({ message: '请求失败' })
  })
})

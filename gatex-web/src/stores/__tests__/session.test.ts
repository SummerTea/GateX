import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { http } from '@/api/http'
import { resolveAccess } from '@/router/guards'
import { routes } from '@/router/routes'
import * as storage from '@/session/storage'
import { USER_POLL_INTERVAL_MS, useSessionStore } from '../session'

type Reply = { status?: number; data?: unknown }
const ok = (data: unknown): Reply => ({ status: 200, data: { code: 0, message: 'success', data } })
const fail = (status: number, extra: Record<string, unknown> = {}): Reply => ({ status, data: { code: status, message: `e${status}`, ...extra } })

const calls: { key: string; body: any; auth: string }[] = []
let handlers: Record<string, (c: InternalAxiosRequestConfig, body: any) => Reply> = {}

const adapter: AxiosAdapter = async (config) => {
  const key = `${String(config.method).toUpperCase()} ${String(config.url).split('?')[0]}`
  const body = typeof config.data === 'string' ? JSON.parse(config.data) : config.data
  calls.push({ key, body, auth: String(config.headers.Authorization ?? '') })
  const reply = handlers[key]?.(config, body) ?? fail(404)
  const response = { data: reply.data, status: reply.status ?? 200, statusText: '', headers: {}, config }
  if (response.status >= 400) throw new AxiosError('x', String(response.status), config, null, response)
  return response
}
const callsTo = (key: string) => calls.filter((c) => c.key === key)

const team = { id: 1, code: 'c', name: 'n', path: '/1/' }
const gatexSession = (extra: Record<string, unknown> = {}) => ({
  session_token: 'gxs_1',
  expires_at: new Date(Date.now() + 3600_000).toISOString(),
  user: { id: 1, email: 'a@b', display_name: 'A', must_change_password: false },
  memberships: [{ member_id: 9, role: 'team_member' as const, status: 'active', team }],
  ...extra
})
const selectResp = (userId: number, role = 'user') => ({
  access_token: 'at', refresh_token: 'rt', expires_in: 3600, token_type: 'Bearer',
  user: { id: userId, role }, member: { id: 9, role: 'team_member', status: 'active' }, team
})

beforeEach(() => {
  localStorage.clear()
  calls.length = 0
  handlers = {}
  http.defaults.adapter = adapter
  setActivePinia(createPinia())
})
afterEach(() => vi.useRealTimers())

describe('identity verification', () => {
  const seed = (authUserId: number) => {
    storage.writeGatexSession(gatexSession())
    storage.writeUpstreamSession({ access_token: 't', refresh_token: 'r', expires_in: 3600 }, { id: authUserId, role: 'admin' })
    storage.writeMember({ member_id: 9, role: 'team_member', team, native_user_id: 11 })
  }

  it('restore: a foreign upstream identity is dropped and the shell is not rendered (no admin menu)', () => {
    seed(99)
    const s = useSessionStore()
    s.restore()
    expect(s.hasMember).toBe(false)
    expect(s.isPlatformAdmin).toBe(false)
    expect(s.roles).toEqual([])
    expect(storage.getAuthToken()).toBeNull()
    expect(storage.getRefreshToken()).toBeNull()
    expect(storage.getUpstreamUser()).toBeNull()
    expect(storage.readGatexSession()).not.toBeNull()
    const meta = routes.find((r) => r.name === 'dashboard')!.meta!
    expect(resolveAccess(meta, '/dashboard', { hasGatexSession: s.isAuthenticated, hasUpstreamToken: s.hasMember, roles: s.roles })).toMatchObject({ name: 'select-team' })
  })

  it('restore: a matching pair is accepted and roles come from the verified pair', () => {
    seed(11)
    const s = useSessionStore()
    s.restore()
    expect(s.hasMember).toBe(true)
    expect(s.roles).toEqual(['platform_admin', 'team_member'])
  })

  it('restore: upstream identity without any member record is dropped', () => {
    storage.writeGatexSession(gatexSession())
    storage.writeUpstreamSession({ access_token: 't', refresh_token: 'r', expires_in: 3600 }, { id: 3, role: 'admin' })
    const s = useSessionStore()
    s.restore()
    expect(s.isPlatformAdmin).toBe(false)
    expect(storage.getAuthToken()).toBeNull()
  })

  it('selectTeam persists native_user_id from the select-team response user.id', async () => {
    storage.writeGatexSession(gatexSession())
    handlers['POST /gatex/auth/select-team'] = () => ok(selectResp(11))
    handlers['GET /auth/me'] = () => ok({ id: 11, role: 'user' })
    const s = useSessionStore()
    s.restore()
    await s.selectTeam(9)
    expect(storage.readMember()!.native_user_id).toBe(11)
    expect(s.hasMember).toBe(true)
  })

  it('selectTeam sends the current upstream refresh token as previous_refresh_token', async () => {
    storage.writeGatexSession(gatexSession())
    storage.writeUpstreamSession({ access_token: 'old', refresh_token: 'r-old', expires_in: 3600 }, { id: 11, role: 'user' })
    storage.writeMember({ member_id: 9, role: 'team_member', team, native_user_id: 11 })
    handlers['POST /gatex/auth/select-team'] = () => ok(selectResp(12))
    handlers['GET /auth/me'] = () => ok({ id: 12, role: 'user' })
    const s = useSessionStore()
    s.restore()
    await s.selectTeam(9)
    expect(callsTo('POST /gatex/auth/select-team')[0].body).toEqual({ member_id: 9, previous_refresh_token: 'r-old' })
  })

  it('selectTeam omits previous_refresh_token when there is none', async () => {
    storage.writeGatexSession(gatexSession())
    handlers['POST /gatex/auth/select-team'] = () => ok(selectResp(11))
    handlers['GET /auth/me'] = () => ok({ id: 11, role: 'user' })
    const s = useSessionStore()
    s.restore()
    await s.selectTeam(9)
    expect(callsTo('POST /gatex/auth/select-team')[0].body).toEqual({ member_id: 9 })
  })
})

describe('login', () => {
  it('best-effort revokes the previous session upstream refresh token before clearing it', async () => {
    storage.writeUpstreamSession({ access_token: 'old', refresh_token: 'r-old', expires_in: 3600 }, { id: 11, role: 'admin' })
    storage.writeMember({ member_id: 9, role: 'team_admin', team, native_user_id: 11 })
    handlers['POST /gatex/auth/login'] = () => ok({ ...gatexSession(), session_token: 'gxs_2' })
    handlers['POST /auth/logout'] = () => fail(500)
    const s = useSessionStore()
    await s.login('a@b', 'pw')
    const revoke = callsTo('POST /auth/logout')[0]
    expect(revoke.body).toEqual({ refresh_token: 'r-old' })
    expect(revoke.auth).toBe('Bearer old')
    expect(storage.getAuthToken()).toBeNull()
    expect(storage.readMember()).toBeNull()
    expect(storage.getGatexSessionToken()).toBe('gxs_2')
  })

  it('a failed login stores nothing and does not touch the previous upstream session', async () => {
    storage.writeUpstreamSession({ access_token: 'old', refresh_token: 'r-old', expires_in: 3600 }, { id: 11, role: 'user' })
    handlers['POST /gatex/auth/login'] = () => fail(401, { reason: 'INVALID_CREDENTIALS' })
    await expect(useSessionStore().login('a@b', 'bad')).rejects.toMatchObject({ status: 401 })
    expect(storage.readGatexSession()).toBeNull()
    expect(storage.getAuthToken()).toBe('old')
    expect(callsTo('POST /auth/logout')).toHaveLength(0)
  })
})

describe('profile freshness', () => {
  it('refreshProfile updates display name and memberships from the backend', async () => {
    storage.writeGatexSession(gatexSession())
    handlers['GET /gatex/auth/me'] = () => ok({ id: 1, email: 'a@b', display_name: 'Renamed', must_change_password: false })
    handlers['GET /gatex/auth/memberships'] = () => ok([{ member_id: 9, role: 'team_member', status: 'active', team }, { member_id: 10, role: 'team_admin', status: 'active', team: { ...team, id: 2, path: '/1/2/' } }])
    const s = useSessionStore()
    s.restore()
    await s.refreshProfile()
    expect(s.displayName).toBe('Renamed')
    expect(s.memberships).toHaveLength(2)
    expect(storage.readGatexSession()!.memberships).toHaveLength(2)
  })

  it('polls upstream /auth/me every 60s, updating auth_user and the role', async () => {
    vi.useFakeTimers()
    storage.writeGatexSession(gatexSession())
    storage.writeUpstreamSession({ access_token: 't', refresh_token: 'r', expires_in: 3600 }, { id: 11, role: 'user' })
    storage.writeMember({ member_id: 9, role: 'team_member', team, native_user_id: 11 })
    let role = 'user'
    handlers['GET /auth/me'] = () => ok({ id: 11, role })
    const s = useSessionStore()
    s.restore()
    expect(s.isPlatformAdmin).toBe(false)
    s.startUserPolling()
    role = 'admin'
    await vi.advanceTimersByTimeAsync(USER_POLL_INTERVAL_MS + 10)
    expect(callsTo('GET /auth/me')).toHaveLength(1)
    expect(storage.getUpstreamUser()!.role).toBe('admin')
    expect(s.isPlatformAdmin).toBe(true)
    s.stopUserPolling()
    await vi.advanceTimersByTimeAsync(USER_POLL_INTERVAL_MS * 2)
    expect(callsTo('GET /auth/me')).toHaveLength(1)
  })

  it('a polled identity that is not the member drops the upstream pair (guards then bounce to /select-team)', async () => {
    storage.writeGatexSession(gatexSession())
    storage.writeUpstreamSession({ access_token: 't', refresh_token: 'r', expires_in: 3600 }, { id: 11, role: 'user' })
    storage.writeMember({ member_id: 9, role: 'team_member', team, native_user_id: 11 })
    handlers['GET /auth/me'] = () => ok({ id: 77, role: 'admin' })
    const s = useSessionStore()
    s.restore()
    await s.pollUpstreamUser()
    expect(s.hasMember).toBe(false)
    expect(s.isPlatformAdmin).toBe(false)
    expect(storage.getAuthToken()).toBeNull()
  })
})

describe('silent recovery', () => {
  it('keeps the shell state stable while re-selecting (no flicker, no guard bounce)', async () => {
    storage.writeGatexSession(gatexSession())
    storage.writeUpstreamSession({ access_token: 't', refresh_token: 'r', expires_in: 3600 }, { id: 11, role: 'user' })
    storage.writeMember({ member_id: 9, role: 'team_member', team, native_user_id: 11 })
    let during: boolean | null = null
    const s = useSessionStore()
    handlers['POST /gatex/auth/select-team'] = () => {
      during = s.hasMember
      return ok(selectResp(11))
    }
    handlers['GET /auth/me'] = () => ok({ id: 11, role: 'user' })
    s.restore()
    expect(await s.recoverUpstreamSession()).toBe(true)
    expect(during).toBe(true)
    expect(s.hasMember).toBe(true)
  })
})

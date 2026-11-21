/**
 * In-memory backend for dev (`VITE_GATEX_MOCK=1`). Stateless tokens so a page reload keeps working.
 * Answers the GateX auth contract and the upstream endpoints the shell calls.
 */
import axios, { AxiosError, CanceledError, type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { http } from '../http'
import type { Membership } from '../types'
import { MOCK_TOTP_CODE, people, teams, type SeedMember, type SeedPerson } from './seed'
import { resetUserData, userRoutes } from './userData'

const ACCESS_TTL_S = Number(import.meta.env.VITE_GATEX_MOCK_TTL) || 1800
const SESSION_TTL_MS = 12 * 3600 * 1000

class MockHttpError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string
  ) {
    super(message)
  }
}

/** `?mock=backend-mode` on the page URL (read once at install) or VITE_GATEX_MOCK_BACKEND_MODE=1. */
let backendMode = import.meta.env.VITE_GATEX_MOCK_BACKEND_MODE === '1'

const seedState = () => new Map(people.map((p) => [p.id, { password: p.password, mustChange: p.must_change_password, name: p.display_name }]))
const state = seedState()

function person(id: number): SeedPerson {
  const p = people.find((x) => x.id === id)
  if (!p) throw new MockHttpError(401, 'INVALID_TOKEN', 'invalid token')
  return p
}

function toMembership(m: SeedMember): Membership {
  return { member_id: m.member_id, role: m.role, status: 'active', team: teams[m.team_id] }
}

function gatexUser(p: SeedPerson) {
  const s = state.get(p.id)!
  return { id: p.id, email: p.email, display_name: s.name, must_change_password: s.mustChange }
}

function nativeUser(p: SeedPerson, m: SeedMember) {
  return {
    id: 1000 + m.member_id,
    email: p.upstream_role === 'admin' ? p.email : `${teams[m.team_id].code}-${p.email}`,
    username: s(p).name,
    role: p.upstream_role,
    status: 'active'
  }
}

const s = (p: SeedPerson) => state.get(p.id)!

function bearer(config: InternalAxiosRequestConfig): string {
  const h = config.headers.Authorization
  return typeof h === 'string' && h.startsWith('Bearer ') ? h.slice(7) : ''
}

function gxsPerson(config: InternalAxiosRequestConfig): SeedPerson {
  const m = /^gxs_mock_(\d+)$/.exec(bearer(config))
  if (!m) throw new MockHttpError(401, 'INVALID_SESSION', 'invalid session')
  return person(Number(m[1]))
}

function memberOf(p: SeedPerson, memberId: number): SeedMember {
  const m = p.members.find((x) => x.member_id === memberId)
  if (!m) throw new MockHttpError(403, 'FORBIDDEN', 'not a member of this team')
  return m
}

function accessMember(config: InternalAxiosRequestConfig): { p: SeedPerson; m: SeedMember } {
  const t = /^mockat\.(\d+)\.(\d+)\.(\d+)$/.exec(bearer(config))
  if (!t || Number(t[3]) <= Date.now()) throw new MockHttpError(401, 'TOKEN_EXPIRED', 'token expired')
  const native = Number(t[1])
  const p = people.find((x) => x.members.some((m) => 1000 + m.member_id === native))
  if (!p) throw new MockHttpError(401, 'INVALID_TOKEN', 'invalid token')
  return { p, m: memberOf(p, Number(t[2])) }
}

function mintPair(member: SeedMember) {
  const nonce = Math.random().toString(36).slice(2, 10)
  return {
    access_token: `mockat.${1000 + member.member_id}.${member.member_id}.${Date.now() + ACCESS_TTL_S * 1000}`,
    refresh_token: `mockrt.${1000 + member.member_id}.${member.member_id}.${nonce}`,
    expires_in: ACCESS_TTL_S,
    token_type: 'Bearer'
  }
}

type Handler = (config: InternalAxiosRequestConfig, body: any) => unknown

const routes: Record<string, Handler> = {
  'POST /gatex/auth/login': (_c, body) => {
    const p = people.find((x) => x.email.toLowerCase() === String(body?.email ?? '').toLowerCase())
    if (!p || s(p).password !== body?.password) throw new MockHttpError(401, 'INVALID_CREDENTIALS', '邮箱或密码错误')
    return {
      session_token: `gxs_mock_${p.id}`,
      expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      user: gatexUser(p),
      memberships: p.members.map(toMembership)
    }
  },
  'GET /gatex/auth/memberships': (c) => gxsPerson(c).members.map(toMembership),
  'POST /gatex/auth/select-team': (c, body) => {
    const p = gxsPerson(c)
    const m = memberOf(p, Number(body?.member_id))
    if (s(p).mustChange) throw new MockHttpError(403, 'PASSWORD_CHANGE_REQUIRED', '请先修改密码')
    if (backendMode && p.upstream_role !== 'admin') throw new MockHttpError(409, 'GATEX_BACKEND_MODE', 'backend mode is enabled')
    if (p.totp) {
      if (!body?.totp_code) throw new MockHttpError(400, 'TOTP_REQUIRED', 'totp code required')
      if (body.totp_code !== MOCK_TOTP_CODE) throw new MockHttpError(400, 'TOTP_INVALID', 'invalid totp code')
    }
    return { ...mintPair(m), user: nativeUser(p, m), member: { id: m.member_id, role: m.role, status: 'active' }, team: teams[m.team_id] }
  },
  'POST /gatex/auth/logout': (c) => {
    gxsPerson(c)
    return {}
  },
  'POST /gatex/auth/change-password': (c, body) => {
    const p = gxsPerson(c)
    if (s(p).password !== body?.old) throw new MockHttpError(400, 'INVALID_PASSWORD', '当前密码错误')
    const next = String(body?.new ?? '')
    if (next.length < 8 || next.length > 72) throw new MockHttpError(400, 'WEAK_PASSWORD', '密码长度需为 8 至 72 位')
    s(p).password = next
    s(p).mustChange = false
    return {}
  },
  'GET /gatex/auth/me': (c) => gatexUser(gxsPerson(c)),
  'PATCH /gatex/auth/me': (c, body) => {
    const p = gxsPerson(c)
    if (typeof body?.display_name === 'string' && body.display_name.trim()) s(p).name = body.display_name.trim()
    return gatexUser(p)
  },
  'GET /gatex/team/context': (c) => {
    const { m } = accessMember(c)
    const team = teams[m.team_id]
    return {
      member: { id: m.member_id, role: m.role, status: 'active' },
      team,
      role: m.role,
      scope_root: Number(team.path.split('/').filter(Boolean)[0])
    }
  },
  'GET /auth/me': (c) => {
    const { p, m } = accessMember(c)
    return { ...nativeUser(p, m), run_mode: 'standard' }
  },
  'POST /auth/refresh': (_c, body) => {
    const t = /^mockrt\.(\d+)\.(\d+)\.\w+$/.exec(String(body?.refresh_token ?? ''))
    if (!t) throw new MockHttpError(401, 'INVALID_REFRESH_TOKEN', 'invalid refresh token')
    const p = people.find((x) => x.members.some((m) => m.member_id === Number(t[2])))
    if (!p) throw new MockHttpError(401, 'INVALID_REFRESH_TOKEN', 'invalid refresh token')
    return mintPair(memberOf(p, Number(t[2])))
  },
  'POST /auth/logout': () => ({}),
  ...userRoutes({
    memberId: (c) => accessMember(c as InternalAxiosRequestConfig).m.member_id,
    fail: (status, reason, message) => {
      throw new MockHttpError(status, reason, message)
    }
  })
}

function respond(config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosResponse {
  return { data, status, statusText: String(status), headers: {}, config }
}

export interface MockFault {
  /** Upper-case HTTP method; omitted = any. */
  method?: string
  /** Path relative to /api/v1, e.g. `/keys` or `/keys/:id`. */
  path: string
  /** Respond with this HTTP status (error envelope unless `body` is given). */
  status?: number
  /** Replaces the response body (the full `{code,message,...}` envelope). */
  body?: Record<string, unknown>
  /** Extra delay before the response (or before falling through to the real handler). */
  delayMs?: number
  /** How many matching requests the fault applies to (default: unlimited). */
  times?: number
}

let faults: Array<MockFault & { left: number }> = []
const DEFAULT_LATENCY_MS = 120
let latencyMs = DEFAULT_LATENCY_MS

/** Inject a failure / slow response for matching requests; consumed first-match-first. */
export function setMockFault(fault: MockFault): void {
  faults.push({ ...fault, left: fault.times ?? Infinity })
}

export function clearMockFaults(): void {
  faults = []
}

/** Simulated network latency of every mock response (tests use 0). */
export function setMockLatency(ms: number): void {
  latencyMs = ms
}

/** Wait `ms`, rejecting with a CanceledError when the request's signal aborts first. */
function wait(ms: number, config: InternalAxiosRequestConfig): Promise<void> {
  const signal = config.signal as AbortSignal | undefined
  if (signal?.aborted) return Promise.reject(new CanceledError(undefined, config))
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new CanceledError(undefined, config))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const normalisePath = (path: string): string => path.replace(/^\/keys\/\d+$/, '/keys/:id')

export const mockAdapter: AxiosAdapter = async (config) => {
  const method = String(config.method || 'get').toUpperCase()
  const path = String(config.url || '').replace(/^\/api\/v1/, '').split('?')[0]
  const route = normalisePath(path)
  // Dev/browser-test aid: a page may define `window.__GATEX_MOCK_LOG__ = []` to record every request.
  ;(globalThis as { __GATEX_MOCK_LOG__?: unknown[] }).__GATEX_MOCK_LOG__?.push({ method, path, params: config.params, body: config.data })
  const fault = faults.find((f) => f.left > 0 && f.path === route && (!f.method || f.method.toUpperCase() === method))
  if (fault) fault.left--
  await wait(latencyMs + (fault?.delayMs ?? 0), config)
  if (fault && (fault.status !== undefined || fault.body !== undefined)) {
    const status = fault.status ?? 200
    const data = fault.body ?? { code: status, message: 'mock fault', reason: 'MOCK_FAULT' }
    const res = respond(config, status, data)
    if (status >= 400) throw new AxiosError(String(data.message ?? 'mock fault'), String(status), config, null, res)
    return res
  }
  const handler = routes[`${method} ${route}`]
  let body: unknown = config.data
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      body = {}
    }
  }
  try {
    if (!handler) throw new MockHttpError(404, 'NOT_FOUND', `mock: no handler for ${method} ${path}`)
    return respond(config, 200, { code: 0, message: 'success', data: handler(config, body) })
  } catch (e) {
    if (!(e instanceof MockHttpError)) throw e
    // Like the Go envelope: `code` is the HTTP status, `reason` the machine-readable error.
    const res = respond(config, e.status, { code: e.status, message: e.message, reason: e.reason })
    throw new AxiosError(e.message, String(e.status), config, null, res)
  }
}

/** Test helper: restore the seeded passwords, flags and names. */
export function resetMockState(): void {
  state.clear()
  seedState().forEach((v, k) => state.set(k, v))
  resetUserData()
  clearMockFaults()
  latencyMs = DEFAULT_LATENCY_MS
  backendMode = false
}

/** Test/dev switch for the 409 GATEX_BACKEND_MODE branch of select-team (non-admin rows). */
export function setMockBackendMode(on: boolean): void {
  backendMode = on
}

/** Route the shared axios instances (http.ts and the bare axios used by tokenRefresh.ts) to the mock. */
export function installMock(): void {
  if (new URLSearchParams(window.location.search).get('mock') === 'backend-mode') backendMode = true
  axios.defaults.adapter = mockAdapter
  http.defaults.adapter = mockAdapter
}

/**
 * The single HTTP layer. Mirrors frontend/src/api/client.ts (envelope unwrap, error shape,
 * 401 -> shared refresh -> retry once) and adds GateX session handling through injected hooks.
 */
import axios, { type AxiosError, type AxiosInstance, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { i18n } from '@/i18n'
import { getAuthToken, getGatexSessionToken, getRefreshToken, getUpstreamUser } from '@/session/storage'
import { refreshAuthTokens } from './tokenRefresh'
import { getAPIBaseURL } from './url'
import type { ApiResponse } from './types'

declare module 'axios' {
  interface AxiosRequestConfig {
    /** Internal: request already retried once after a 401. */
    _retry?: boolean
    /** Internal: session epoch when the request was created (see HttpHooks.getEpoch). */
    _epoch?: number
    /** Skip all 401 recovery (caller manages auth, e.g. /auth/me with a fresh token). */
    skipAuthHandling?: boolean
  }
}

export interface HttpHooks {
  /**
   * Identity epoch: bumped on login, logout, user-initiated team selection and cross-tab identity
   * changes. A 401 for a request created under an older epoch is rejected and never retried, so a
   * request fired for team A can never be replayed with team B's token.
   */
  getEpoch: () => number
  /** A /gatex/auth/* call returned 401: clear everything and go to /login. */
  onGatexSessionInvalid: () => void
  /**
   * Upstream refresh was rejected (4xx): clear the four upstream keys and silently
   * select-team(current member) once. Resolve true when a new upstream session is stored.
   */
  recoverUpstreamSession: () => Promise<boolean>
  /** Silent recovery failed: go to /select-team. */
  onUpstreamSessionLost: () => void
}

let hooks: HttpHooks = {
  getEpoch: () => 0,
  onGatexSessionInvalid: () => {},
  recoverUpstreamSession: async () => false,
  onUpstreamSessionLost: () => {}
}

export function setHttpHooks(next: HttpHooks): void {
  hooks = next
}

export const http: AxiosInstance = axios.create({
  baseURL: getAPIBaseURL(),
  timeout: 30000,
  headers: { 'Content-Type': 'application/json' }
})

const tr = (key: string): string => i18n.global.t(key)

/** URL path without query/hash, relative to the API base. */
function apiPath(url: string): string {
  const path = url.split(/[?#]/)[0]
  const base = getAPIBaseURL()
  return path.startsWith(`${base}/`) ? path.slice(base.length) : path
}
const isGatexAuthUrl = (url: string): boolean => apiPath(url).startsWith('/gatex/auth/')
const isGatexLoginUrl = (url: string): boolean => apiPath(url) === '/gatex/auth/login'

const getUserTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return 'UTC'
  }
}

http.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const url = String(config.url || '')
  if (config._epoch === undefined) config._epoch = hooks.getEpoch()
  if (config.headers && !config.headers.Authorization && !isGatexLoginUrl(url)) {
    const token = isGatexAuthUrl(url) ? getGatexSessionToken() : getAuthToken()
    if (token) config.headers.Authorization = `Bearer ${token}`
  }
  if (config.headers) config.headers['Accept-Language'] = 'zh-CN'
  if (config.method === 'get') {
    config.params = { ...(config.params ?? {}), timezone: getUserTimezone() }
  }
  return config
})

const isTotpReason = (reason: unknown): boolean => reason === 'TOTP_REQUIRED' || reason === 'TOTP_INVALID'

const parseRetryAfterSeconds = (headers: unknown): number | undefined => {
  const raw = (headers as Record<string, unknown> | undefined)?.['retry-after']
  if (typeof raw !== 'string' || !/^\d+$/.test(raw.trim())) return undefined
  return Number(raw.trim())
}

function bearerOf(config: InternalAxiosRequestConfig): string | null {
  const headers = config.headers as Record<string, unknown> | undefined
  const auth = headers?.Authorization ?? headers?.authorization
  return typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : null
}

const sessionChanged = () =>
  Promise.reject({ status: 401, code: 'AUTH_SESSION_CHANGED', message: tr('http.sessionChanged') })

async function handleUpstream401(original: InternalAxiosRequestConfig): Promise<AxiosResponse> {
  // Created under an older identity (team switched / logged out meanwhile): never replay it.
  if (original._epoch !== hooks.getEpoch()) return sessionChanged()
  const refreshToken = getRefreshToken()
  const userId = getUpstreamUser()?.id ?? null
  original._retry = true

  let accessToken: string
  try {
    if (!refreshToken) throw new Error('No refresh token available')
    accessToken = (await refreshAuthTokens({ failedAccessToken: bearerOf(original) })).access_token
  } catch (refreshError) {
    if (original._epoch !== hooks.getEpoch()) return sessionChanged()
    // Another tab replaced the upstream identity while the refresh was in flight.
    const nowId = getUpstreamUser()?.id ?? null
    if (userId !== null && nowId !== null && nowId !== userId) return sessionChanged()

    if (axios.isAxiosError(refreshError)) {
      const s = refreshError.response?.status ?? 0
      if (s === 0 || s === 429 || s >= 500) {
        return Promise.reject({
          status: s,
          code: 'TOKEN_REFRESH_UNAVAILABLE',
          message: (refreshError.response?.data as { message?: string } | undefined)?.message || tr('http.refreshUnavailable')
        })
      }
    }

    // Refresh token rejected (4xx) or absent. The recovery is one shared promise: every request
    // of this epoch that hit a 401 awaits it and retries once.
    const recovered = await hooks.recoverUpstreamSession()
    if (original._epoch !== hooks.getEpoch()) return sessionChanged()
    if (recovered) {
      original.headers.Authorization = `Bearer ${getAuthToken()}`
      return http(original)
    }
    hooks.onUpstreamSessionLost()
    return Promise.reject({ status: 401, code: 'TOKEN_REFRESH_FAILED', message: tr('http.sessionExpired') })
  }

  if (original._epoch !== hooks.getEpoch()) return sessionChanged()
  original.headers.Authorization = `Bearer ${accessToken}`
  return http(original)
}

http.interceptors.response.use(
  (response: AxiosResponse) => {
    const body = response.data as ApiResponse<unknown>
    // A 200 that is not the {code,message,data} envelope (e.g. an HTML fallback page) is an error.
    if (!body || typeof body !== 'object' || !('code' in body)) {
      return Promise.reject({ status: response.status, code: 'INVALID_RESPONSE', message: tr('http.invalidResponse') })
    }
    if (body.code === 0) {
      response.data = body.data
      return response
    }
    const resp = body as unknown as Record<string, unknown>
    return Promise.reject({
      status: response.status,
      code: body.code,
      message: body.message || tr('http.unknownError'),
      reason: resp.reason,
      metadata: resp.metadata
    })
  },
  async (error: AxiosError<ApiResponse<unknown>>) => {
    if (error.code === 'ERR_CANCELED' || axios.isCancel(error)) return Promise.reject(error)

    if (error.response) {
      const { status, data } = error.response
      const config = error.config as InternalAxiosRequestConfig
      const url = String(config?.url || '')
      const apiData = (typeof data === 'object' && data !== null ? data : {}) as Record<string, any>

      if (status === 401 && !config.skipAuthHandling) {
        if (isGatexAuthUrl(url)) {
          // TOTP prompts are not an expired session; login failures stay on /login.
          if (!isGatexLoginUrl(url) && !isTotpReason(apiData.reason)) hooks.onGatexSessionInvalid()
        } else if (!config._retry) {
          return handleUpstream401(config)
        }
      }

      return Promise.reject({
        status,
        code: apiData.code,
        reason: apiData.reason,
        message: apiData.message || apiData.detail || tr('http.requestFailed'),
        metadata: apiData.metadata,
        retry_after_seconds: parseRetryAfterSeconds(error.response.headers)
      })
    }

    return Promise.reject({
      status: 0,
      code: error.code || 'ERR_NETWORK',
      message: tr('http.networkError')
    })
  }
)

export default http

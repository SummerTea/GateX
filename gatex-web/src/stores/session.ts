import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import * as gatexAuth from '@/api/gatexAuth'
import { refreshAuthTokens } from '@/api/tokenRefresh'
import type { CurrentMember, Membership, Role, UpstreamUser } from '@/api/types'
import * as storage from '@/session/storage'
import type { GatexSessionState } from '@/session/storage'

/** Proactive refresh lead time (mirrors frontend/src/stores/auth.ts:23). */
export const TOKEN_REFRESH_BUFFER_MS = 120 * 1000
/** Upstream user poll interval (mirrors frontend/src/stores/auth.ts:22). */
export const USER_POLL_INTERVAL_MS = 60 * 1000

function isExpired(expiresAt: string | number): boolean {
  const ms = typeof expiresAt === 'number' ? (expiresAt < 1e12 ? expiresAt * 1000 : expiresAt) : Date.parse(expiresAt)
  return Number.isFinite(ms) && ms <= Date.now()
}

/** Identity epoch shared with http.ts through hooks; not reactive on purpose. */
let epoch = 0
export const getEpoch = (): number => epoch

export const useSessionStore = defineStore('session', () => {
  const gatex = ref<GatexSessionState | null>(null)
  const member = ref<CurrentMember | null>(null)
  const upstreamUser = ref<UpstreamUser | null>(null)
  const hasUpstreamToken = ref(false)
  const restored = ref(false)

  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let recovering: Promise<boolean> | null = null

  const isAuthenticated = computed(() => gatex.value !== null)
  /** The upstream identity belongs to the current GateX member: the only state the shell may render. */
  const verified = computed(
    () =>
      hasUpstreamToken.value &&
      upstreamUser.value !== null &&
      member.value !== null &&
      member.value.native_user_id === upstreamUser.value.id
  )
  const hasMember = verified
  const isPlatformAdmin = computed(() => verified.value && upstreamUser.value?.role === 'admin')
  const memberships = computed<Membership[]>(() => gatex.value?.memberships ?? [])
  const mustChangePassword = computed(() => gatex.value?.user.must_change_password === true)
  const displayName = computed(() => gatex.value?.user.display_name || gatex.value?.user.email || '')
  /** platform_admin comes from the upstream user row; team roles from the current member. */
  const roles = computed<Role[]>(() => {
    const r: Role[] = []
    if (!verified.value) return r
    if (isPlatformAdmin.value) r.push('platform_admin')
    r.push(member.value!.role)
    return r
  })

  function syncFromStorage(): void {
    const s = storage.readGatexSession()
    gatex.value = s && !isExpired(s.expires_at) ? s : null
    // Never render the shell with an upstream identity that is not the member's.
    if (gatex.value && storage.isIdentityMismatched()) storage.clearUpstreamSession()
    hasUpstreamToken.value = !!storage.getAuthToken()
    upstreamUser.value = storage.getUpstreamUser()
    member.value = storage.readMember()
  }

  function stopRefreshTimer(): void {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
  }

  async function performRefresh(): Promise<void> {
    if (!storage.getRefreshToken()) return
    try {
      await refreshAuthTokens()
      scheduleRefresh()
    } catch {
      // Like upstream: do not clear anything here; the 401 handler in http.ts decides.
    }
  }

  function scheduleRefresh(): void {
    stopRefreshTimer()
    const expiresAt = storage.getTokenExpiresAt()
    if (expiresAt === null || !storage.getRefreshToken()) return
    const delay = Math.max(0, expiresAt - Date.now() - TOKEN_REFRESH_BUFFER_MS)
    refreshTimer = setTimeout(() => void performRefresh(), delay)
  }

  /** Restore from storage once (idempotent). */
  function restore(): void {
    if (restored.value) return
    syncFromStorage()
    restored.value = true
    if (hasUpstreamToken.value) scheduleRefresh()
  }

  /** Re-read storage after a cross-tab change. */
  function resync(): void {
    const before = upstreamUser.value?.id ?? null
    syncFromStorage()
    if ((upstreamUser.value?.id ?? null) !== before) epoch++
    if (hasUpstreamToken.value) scheduleRefresh()
    else stopRefreshTimer()
  }

  /** Drop a mismatched upstream identity (never touches the GateX session). */
  function dropUpstreamIdentity(): void {
    epoch++
    storage.clearUpstreamSession()
    stopRefreshTimer()
    syncFromStorage()
  }

  function clearLocal(): void {
    epoch++
    stopRefreshTimer()
    stopUserPolling()
    storage.clearAll()
    gatex.value = null
    member.value = null
    upstreamUser.value = null
    hasUpstreamToken.value = false
  }

  async function login(email: string, password: string): Promise<void> {
    const resp = await gatexAuth.login(email, password)
    // A previous session's upstream refresh token is revoked best-effort before it is dropped.
    const previousRefresh = storage.getRefreshToken()
    if (previousRefresh) {
      try {
        await gatexAuth.revokeUpstreamRefreshToken(previousRefresh)
      } catch {
        // best effort
      }
    }
    epoch++
    storage.clearUpstreamSession()
    storage.clearMember()
    stopRefreshTimer()
    const next: GatexSessionState = {
      session_token: resp.session_token,
      expires_at: resp.expires_at,
      user: resp.user,
      memberships: resp.memberships
    }
    storage.writeGatexSession(next)
    syncFromStorage()
    gatex.value = next
  }

  async function commitSelection(memberId: number, totpCode: string | undefined, isRecovery: boolean): Promise<void> {
    const startEpoch = epoch
    let resp
    try {
      resp = await gatexAuth.selectTeam(memberId, totpCode, isRecovery ? null : storage.getRefreshToken())
    } catch (e) {
      if ((e as { reason?: string }).reason === 'PASSWORD_CHANGE_REQUIRED' && gatex.value) {
        patchGatexUser({ must_change_password: true })
      }
      throw e
    }
    const user = await gatexAuth.fetchUpstreamMe(resp.access_token)
    // Logged out / identity changed while the request was in flight: discard the result.
    if (epoch !== startEpoch || !storage.readGatexSession()) throw new Error('session changed during team selection')
    const current: CurrentMember = {
      member_id: resp.member.id,
      role: resp.member.role,
      team: resp.team,
      native_user_id: resp.user.id
    }
    // Same synchronous block so other tabs see a consistent pair when their events fire.
    storage.writeUpstreamSession(resp, user)
    storage.writeMember(current)
    // A user-initiated selection is a new identity for in-flight requests; a silent re-select is not.
    if (!isRecovery) epoch++
    syncFromStorage()
    scheduleRefresh()
  }

  function selectTeam(memberId: number, totpCode?: string): Promise<void> {
    return commitSelection(memberId, totpCode, false)
  }

  /**
   * Silent re-select of the current member after upstream refresh was rejected. One shared promise:
   * all concurrent 401s of the same epoch await it.
   */
  function recoverUpstreamSession(): Promise<boolean> {
    if (recovering) return recovering
    const target = member.value ?? storage.readMember()
    if (!target || !storage.readGatexSession()) return Promise.resolve(false)
    // Refs stay as they are while the re-select runs, so the shell does not flicker or get bounced.
    storage.clearUpstreamSession()
    const p = commitSelection(target.member_id, undefined, true).then(
      () => true,
      () => {
        syncFromStorage()
        return false
      }
    )
    recovering = p
    void p.finally(() => {
      recovering = null
    })
    return p
  }

  function patchGatexUser(patch: Partial<NonNullable<GatexSessionState['user']>>): void {
    if (!gatex.value) return
    const next = { ...gatex.value, user: { ...gatex.value.user, ...patch } }
    storage.writeGatexSession(next)
    gatex.value = next
  }

  async function changePassword(oldPassword: string, newPassword: string): Promise<void> {
    await gatexAuth.changePassword(oldPassword, newPassword)
    patchGatexUser({ must_change_password: false })
  }

  /** GET /gatex/auth/me + /gatex/auth/memberships: refresh display name and memberships. */
  async function refreshProfile(): Promise<void> {
    if (!gatex.value) return
    try {
      const [user, list] = await Promise.all([gatexAuth.getMe(), gatexAuth.listMemberships()])
      if (!gatex.value) return
      const next = { ...gatex.value, user: { ...gatex.value.user, ...user }, memberships: list }
      storage.writeGatexSession(next)
      gatex.value = next
    } catch {
      // stale data is fine; 401 handling lives in http.ts
    }
  }

  /** One poll of upstream /auth/me; a changed identity drops the upstream pair. */
  async function pollUpstreamUser(): Promise<void> {
    if (!verified.value) return
    try {
      const user = await gatexAuth.fetchCurrentUpstreamUser()
      if (!member.value || !storage.getAuthToken()) return
      if (user.id !== member.value.native_user_id) {
        dropUpstreamIdentity()
        return
      }
      storage.writeUpstreamUser(user)
      upstreamUser.value = user
    } catch {
      // keep the session; http.ts already handled auth failures
    }
  }

  function startUserPolling(): void {
    stopUserPolling()
    pollTimer = setInterval(() => void pollUpstreamUser(), USER_POLL_INTERVAL_MS)
  }

  function stopUserPolling(): void {
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = null
  }

  /** Revoke upstream refresh token, then the GateX session; clear all six keys. */
  async function logout(): Promise<void> {
    const refreshToken = storage.getRefreshToken()
    const hadGatex = gatex.value !== null
    // Requests started before this point must not trigger any recovery afterwards.
    epoch++
    if (refreshToken) {
      try {
        await gatexAuth.revokeUpstreamRefreshToken(refreshToken)
      } catch {
        // local state is cleared regardless
      }
    }
    if (hadGatex) {
      try {
        await gatexAuth.logout()
      } catch {
        // ignore
      }
    }
    clearLocal()
  }

  return {
    gatex,
    member,
    upstreamUser,
    hasUpstreamToken,
    restored,
    isAuthenticated,
    hasMember,
    isPlatformAdmin,
    memberships,
    mustChangePassword,
    displayName,
    roles,
    restore,
    resync,
    dropUpstreamIdentity,
    clearLocal,
    login,
    selectTeam,
    recoverUpstreamSession,
    changePassword,
    refreshProfile,
    pollUpstreamUser,
    startUserPolling,
    stopUserPolling,
    logout
  }
})

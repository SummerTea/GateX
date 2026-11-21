/** The ONLY module that knows the GateX auth contract (p1-team-backend.md section 6). */
import { http } from './http'
import type { GatexLoginResponse, GatexUser, Membership, SelectTeamResponse, TeamContext, UpstreamUser } from './types'

export async function login(email: string, password: string): Promise<GatexLoginResponse> {
  return (await http.post<GatexLoginResponse>('/gatex/auth/login', { email, password })).data
}

export async function listMemberships(): Promise<Membership[]> {
  return (await http.get<Membership[]>('/gatex/auth/memberships')).data
}

/**
 * Errors: 403 PASSWORD_CHANGE_REQUIRED, 409 GATEX_BACKEND_MODE,
 * 400 TOTP_REQUIRED (code needed) / 400 TOTP_INVALID (wrong code); 401 is tolerated for both.
 */
export async function selectTeam(
  memberId: number,
  totpCode?: string,
  previousRefreshToken?: string | null
): Promise<SelectTeamResponse> {
  const body: { member_id: number; totp_code?: string; previous_refresh_token?: string } = { member_id: memberId }
  if (totpCode) body.totp_code = totpCode
  if (previousRefreshToken) body.previous_refresh_token = previousRefreshToken
  return (await http.post<SelectTeamResponse>('/gatex/auth/select-team', body)).data
}

export async function logout(): Promise<void> {
  await http.post('/gatex/auth/logout', {})
}

export async function changePassword(oldPassword: string, newPassword: string): Promise<void> {
  await http.post('/gatex/auth/change-password', { old: oldPassword, new: newPassword })
}

export async function getMe(): Promise<GatexUser> {
  return (await http.get<GatexUser>('/gatex/auth/me')).data
}

export async function patchMe(patch: { display_name: string }): Promise<GatexUser> {
  return (await http.patch<GatexUser>('/gatex/auth/me', patch)).data
}

export async function getTeamContext(): Promise<TeamContext> {
  return (await http.get<TeamContext>('/gatex/team/context')).data
}

// ---- existing upstream endpoints (mirrors frontend/src/api/auth.ts) ----

/** GET /auth/me with an explicit access token (the new token is not stored yet). */
export async function fetchUpstreamMe(accessToken: string): Promise<UpstreamUser> {
  const res = await http.get<UpstreamUser & { run_mode?: string }>('/auth/me', {
    headers: { Authorization: `Bearer ${accessToken}` },
    skipAuthHandling: true
  })
  const { run_mode: _runMode, ...user } = res.data
  return user as UpstreamUser
}

/** GET /auth/me with the stored token (periodic freshness poll; goes through 401 handling). */
export async function fetchCurrentUpstreamUser(): Promise<UpstreamUser> {
  const res = await http.get<UpstreamUser & { run_mode?: string }>('/auth/me')
  const { run_mode: _runMode, ...user } = res.data
  return user as UpstreamUser
}

/** Revoke the upstream refresh token; errors are ignored by callers. */
export async function revokeUpstreamRefreshToken(refreshToken: string): Promise<void> {
  await http.post('/auth/logout', { refresh_token: refreshToken }, { skipAuthHandling: true })
}

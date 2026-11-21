/**
 * Real-shaped fixtures: every builder returns exactly what the Go backend puts on the wire
 * (backend/internal/gatex/httpapi/handlers_auth.go, handlers_team.go; authsvc/service.go).
 */
import type { CurrentMember, GatexUser, MemberRole, Membership, SelectTeamResponse, Team, TeamContext } from '../types'

export const team = (over: Partial<Team> = {}): Team => ({ id: 1, code: 'c', name: 'n', path: '/1/', ...over })

/** authsvc.PersonView */
export const gatexUser = (over: Partial<GatexUser> = {}): GatexUser => ({
  id: 1,
  email: 'a@b',
  display_name: 'A',
  must_change_password: false,
  last_login_at: '2026-11-21T08:00:00Z',
  ...over
})

/** authsvc.MembershipView */
export const membership = (memberId: number, role: MemberRole, t: Team = team(), nativeUserId = 1000 + memberId): Membership => ({
  member_id: memberId,
  role,
  status: 'active',
  native_user_id: nativeUserId,
  team: t
})

/** selectTeamResp: `user` is the upstream dto.User (only id and role matter here). */
export const selectTeamResp = (
  over: { memberId?: number; nativeUserId?: number; role?: MemberRole; upstreamRole?: string; access?: string; refresh?: string; team?: Team } = {}
): SelectTeamResponse => {
  const nativeUserId = over.nativeUserId ?? 11
  return {
    access_token: over.access ?? 'at',
    refresh_token: over.refresh ?? 'rt',
    expires_in: 3600,
    token_type: 'Bearer',
    user: { id: nativeUserId, role: over.upstreamRole ?? 'user' },
    member: { id: over.memberId ?? 9, role: over.role ?? 'team_member', status: 'active', native_user_id: nativeUserId },
    team: over.team ?? team()
  }
}

/** contextResp of GET /gatex/team/context. */
export const teamContext = (
  over: { memberId?: number; nativeUserId?: number; role?: MemberRole; platform?: boolean; team?: Team } = {}
): TeamContext => {
  const t = over.team ?? team()
  const role = over.role ?? 'team_member'
  return {
    member: { id: over.memberId ?? 9, role, status: 'active', native_user_id: over.nativeUserId ?? 11 },
    team: t,
    role,
    platform: over.platform ?? false,
    scope_root: t.id
  }
}

/** The persisted `gatex:member` value. */
export const currentMember = (m: Omit<CurrentMember, 'platform' | 'scope_root'> & Partial<CurrentMember>): CurrentMember => ({
  platform: false,
  scope_root: m.team.id,
  ...m
})

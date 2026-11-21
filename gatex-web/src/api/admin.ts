/** Platform administrator API (backend/internal/gatex/httpapi/api.go: /api/v1/gatex/admin/*, handlers_admin.go). */
import { http } from './http'
import type {
  ComplianceStatus,
  ContainResult,
  DrainResult,
  PaginatedResponse,
  MemberView,
  PendingStats,
  PersonListItem,
  PersonLogoutResult,
  PersonStatusResult,
  PreflightWarning,
  ReconcileReport
} from './types'

const A = '/gatex/admin'

/* ---- people (gatex_users) ---- */

export interface ListUsersParams {
  page?: number
  page_size?: number
  /** Substring of the e-mail / display name, at most 100 characters (server side). */
  search?: string
  status?: 'active' | 'disabled' | ''
}

export async function listUsers(p: ListUsersParams, signal?: AbortSignal): Promise<PaginatedResponse<PersonListItem>> {
  const params = { page: p.page, page_size: p.page_size, ...(p.search ? { search: p.search } : {}), ...(p.status ? { status: p.status } : {}) }
  return (await http.get<PaginatedResponse<PersonListItem>>(`${A}/users`, { params, signal })).data
}

/** Every membership of one person (member views, unpaginated). */
export async function listPersonMemberships(id: number, signal?: AbortSignal): Promise<MemberView[]> {
  return (await http.get<MemberView[]>(`${A}/users/${id}/memberships`, { signal })).data
}

/** Ends every session of the person; a 500 GATEX_LOGOUT_INCOMPLETE carries `failed[]` in `error.data`. */
export async function forceLogoutPerson(id: number): Promise<PersonLogoutResult> {
  return (await http.post<PersonLogoutResult>(`${A}/users/${id}/force-logout`, {})).data
}

/** Disabling ends the person's sessions; a platform-admin holder is refused (409 GATEX_PLATFORM_ADMIN_HOLDER). */
export async function setUserStatus(id: number, status: 'active' | 'disabled'): Promise<PersonStatusResult> {
  return (await http.patch<PersonStatusResult>(`${A}/users/${id}`, { status })).data
}

/** The new temporary password is returned once (the person must change it at the next login). */
export async function resetUserPassword(id: number): Promise<{ temp_password: string }> {
  return (await http.post<{ temp_password: string }>(`${A}/users/${id}/reset-password`, {})).data
}

/* ---- system ---- */

export async function pendingStats(signal?: AbortSignal): Promise<PendingStats> {
  return (await http.get<PendingStats>(`${A}/pending`, { signal })).data
}

/** Projects up to `limit` due queue rows (server default 200, maximum 1000). */
export async function drainPending(limit?: number): Promise<DrainResult> {
  return (await http.post<DrainResult>(`${A}/pending/drain`, limit ? { limit } : {})).data
}

export async function preflight(signal?: AbortSignal): Promise<PreflightWarning[]> {
  return (await http.get<PreflightWarning[]>(`${A}/preflight`, { signal })).data
}

export interface ReconcileOptions {
  /** Team path to scan (default: the whole tree). */
  scope_path?: string
  /** Also demote / contain tampered admin rows. */
  contain_tampered?: boolean
}

export async function reconcile(opts: ReconcileOptions = {}): Promise<ReconcileReport> {
  return (await http.post<ReconcileReport>(`${A}/reconcile`, opts)).data
}

/** Demote a tampered admin row, revoke its sessions and rotate its password. */
export async function containMember(memberId: number): Promise<ContainResult> {
  return (await http.post<ContainResult>(`${A}/members/${memberId}/contain`, {})).data
}

/* ---- compliance (upstream /admin/compliance, outside the guard) ---- */

export async function getComplianceStatus(signal?: AbortSignal): Promise<ComplianceStatus> {
  return (await http.get<ComplianceStatus>('/admin/compliance', { signal })).data
}

/** The phrase must be typed by the administrator; the server compares it with the expected one. */
export async function acceptCompliance(phrase: string): Promise<ComplianceStatus> {
  return (await http.post<ComplianceStatus>('/admin/compliance/accept', { phrase, language: 'zh' })).data
}

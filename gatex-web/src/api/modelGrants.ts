/**
 * 模型授权: /api/v1/gatex/team/model-grants/* (backend/internal/gatex/httpapi/handlers_grants.go, grants/manage.go),
 * team administrators and the platform administrator.
 *
 * - The models listed are the ones the actor may grant: every model with access `granted` for the platform admin,
 *   the ones a team admin holds a grant for themselves (转授). `holders` counts holders in the actor's scope.
 * - Holders are the members in scope; `effective: false` means the member, their team or an ancestor team is
 *   disabled, so the grant has no effect now.
 * - A granter outside the viewer's scope is shown as 上级管理员 (`granted_by_name`).
 * - Errors: 404 GATEX_GRANT_MODEL_NOT_FOUND (no such model, or a team admin does not hold it: not told apart),
 *   409 GATEX_GRANT_MODEL_OPEN (access `all`), 404 GATEX_GRANT_MEMBER_NOT_FOUND (outside the scope or removed),
 *   403 GATEX_SELF_TARGET (a team admin themselves), 403 GATEX_ROOT_RESERVED (an upstream administrator row),
 *   400 GATEX_INVALID_REQUEST (1..100 distinct member ids). A refused member is named in `metadata.member_id`.
 */
import { http } from './http'
import type { CatalogStatus } from './catalog'

const G = '/gatex/team/model-grants'

/** Members one grant request may name. */
export const MAX_GRANT_MEMBERS = 100

export interface GrantableModel {
  id: number
  code: string
  display_name: string
  platform: string
  status: CatalogStatus
  holders: number
}

export interface GrantHolder {
  member_id: number
  email: string
  display_name: string
  team_id: number
  team_name: string
  member_status: string
  effective: boolean
  granted_by_name: string
  created_at: string
}

export async function listGrantableModels(signal?: AbortSignal): Promise<GrantableModel[]> {
  return (await http.get<{ items: GrantableModel[] }>(G, { signal })).data.items
}

export async function listGrantHolders(modelId: number, signal?: AbortSignal): Promise<GrantHolder[]> {
  return (await http.get<{ items: GrantHolder[] }>(`${G}/${modelId}/members`, { signal })).data.items
}

/** Members already holding the grant are left as they are; `added` counts the new ones. */
export async function grantModelMembers(modelId: number, memberIds: number[]): Promise<{ added: number }> {
  return (await http.post<{ added: number }>(`${G}/${modelId}/members`, { member_ids: memberIds })).data
}

/** Nothing to remove is not an error (`removed: false`). */
export async function revokeModelMember(modelId: number, memberId: number): Promise<{ removed: boolean }> {
  return (await http.delete<{ removed: boolean }>(`${G}/${modelId}/members/${memberId}`)).data
}

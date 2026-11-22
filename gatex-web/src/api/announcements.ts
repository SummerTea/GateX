/**
 * 公告: upstream's announcement endpoints, unchanged (backend/internal/handler/announcement_handler.go and
 * handler/admin/announcement_handler.go; mirrors frontend/src/api/announcements.ts and api/admin/announcements.ts).
 *
 * `content` is written by an administrator as Markdown and may hold anything, HTML included. It is never
 * put into the page as HTML: see components/house/MarkdownLite.ts.
 */
import { http } from './http'
import type { PaginatedResponse } from './types'

export type AnnouncementStatus = 'draft' | 'active' | 'archived'
/** `popup` asks upstream's own console to open the announcement on login; GateX shows both kinds in the bell. */
export type AnnouncementNotifyMode = 'silent' | 'popup'

/** What a user is shown (GET /announcements): the active announcements addressed to them. */
export interface UserAnnouncement {
  id: number
  title: string
  content: string
  notify_mode: AnnouncementNotifyMode
  starts_at?: string
  ends_at?: string
  /** Absent = unread. */
  read_at?: string
  created_at: string
  updated_at: string
}

export async function listAnnouncements(signal?: AbortSignal): Promise<UserAnnouncement[]> {
  return (await http.get<UserAnnouncement[] | null>('/announcements', { signal })).data ?? []
}

export async function markAnnouncementRead(id: number): Promise<void> {
  await http.post(`/announcements/${id}/read`)
}

/* ---- administration (platform administrator) ---- */

/**
 * Who an announcement is for: any of the groups of conditions, each group all of its conditions
 * (subscription of a group, or a balance comparison). Empty = everyone. GateX's form does not edit it; it is
 * carried through unchanged on save so an announcement targeted in the console keeps its audience.
 */
export interface AnnouncementTargeting {
  any_of?: Array<{ all_of?: Array<{ type: string; operator: string; group_ids?: number[]; value?: number }> }>
}

export interface Announcement {
  id: number
  title: string
  content: string
  status: AnnouncementStatus
  notify_mode: AnnouncementNotifyMode
  targeting: AnnouncementTargeting
  starts_at?: string
  ends_at?: string
  created_at: string
  updated_at: string
}

export interface AnnouncementBody {
  title: string
  content: string
  status: AnnouncementStatus
  notify_mode: AnnouncementNotifyMode
  targeting: AnnouncementTargeting
  /** Unix seconds; 0 clears the bound (shown from now on / never expires). */
  starts_at: number
  ends_at: number
}

/** One upstream user and whether they have read it (GET /admin/announcements/:id/read-status). */
export interface AnnouncementReadRow {
  user_id: number
  email: string
  username: string
  balance: number
  /** The announcement's targeting includes this user. */
  eligible: boolean
  read_at?: string
}

export async function listAdminAnnouncements(
  p: { page: number; page_size: number; status?: string; search?: string },
  signal?: AbortSignal
): Promise<PaginatedResponse<Announcement>> {
  const params = { page: p.page, page_size: p.page_size, ...(p.status ? { status: p.status } : {}), ...(p.search ? { search: p.search } : {}) }
  const { data } = await http.get<PaginatedResponse<Announcement>>('/admin/announcements', { params, signal })
  return { ...data, items: data.items ?? [] }
}

export async function createAnnouncement(body: AnnouncementBody): Promise<Announcement> {
  return (await http.post<Announcement>('/admin/announcements', body)).data
}

export async function updateAnnouncement(id: number, body: AnnouncementBody): Promise<Announcement> {
  return (await http.put<Announcement>(`/admin/announcements/${id}`, body)).data
}

export async function deleteAnnouncement(id: number): Promise<void> {
  await http.delete(`/admin/announcements/${id}`)
}

export async function listAnnouncementReadStatus(
  id: number,
  p: { page: number; page_size: number; search?: string },
  signal?: AbortSignal
): Promise<PaginatedResponse<AnnouncementReadRow>> {
  const params = { page: p.page, page_size: p.page_size, ...(p.search ? { search: p.search } : {}) }
  const { data } = await http.get<PaginatedResponse<AnnouncementReadRow>>(`/admin/announcements/${id}/read-status`, { params, signal })
  return { ...data, items: data.items ?? [] }
}

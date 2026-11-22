/**
 * 审计日志: upstream's audit log, read only (platform administrator; GET /admin/audit-logs and /:id;
 * backend/internal/handler/admin/audit_log_handler.go, mirrors frontend/src/api/admin/audit.ts).
 * It records management-plane operations of upstream and of GateX (the GateX team and admin routes run
 * through the same middleware, and a read of a stored request body writes its own entry).
 * Clearing the log (POST /admin/audit-logs/clear, with a TOTP code) is left to the console.
 */
import { http } from './http'
import { rawJsonMember } from './rawJson'
import type { PaginatedResponse } from './types'

export interface AuditLog {
  id: number
  created_at: string
  actor_user_id?: number
  /** The e-mail of the upstream row that acted (`<team code>-<person's e-mail>` for a team member). */
  actor_email: string
  actor_role: string
  /** jwt | admin_api_key | ... */
  auth_method: string
  credential_masked: string
  /** `admin.accounts.update`, `gatex.team.teams.create`, `gatex.usage_records.body.read`, ... */
  action: string
  method: string
  /** The route template, e.g. /api/v1/gatex/team/teams/:id */
  path: string
  request_id: string
  client_ip: string
  user_agent: string
  /** Redacted by the server; only in the detail. */
  request_body?: string
  status_code: number
  latency_ms: number
  extra?: Record<string, unknown>
}

/** The detail, plus `extra` as the text the server sent (a parsed copy loses long integers). */
export interface AuditLogDetail extends AuditLog {
  extraText: string | null
}

export interface AuditLogQuery {
  page: number
  page_size: number
  /** RFC 3339 */
  start_time?: string
  end_time?: string
  actor_email?: string
  auth_method?: string
  /** exact */
  action?: string
  method?: string
  client_ip?: string
  /** 'true' = status below 400, 'false' = failures */
  success?: 'true' | 'false'
  /** path / action / actor substring */
  q?: string
}

const clean = <T extends object>(p: T): Partial<T> => Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '')) as Partial<T>

export async function listAuditLogs(q: AuditLogQuery, signal?: AbortSignal): Promise<PaginatedResponse<AuditLog>> {
  const { data } = await http.get<PaginatedResponse<AuditLog>>('/admin/audit-logs', { params: clean(q), signal })
  return { ...data, items: data.items ?? [] }
}

/** Marker under which the raw response text travels through the envelope handling of http.ts. */
const RAW = '__raw'

export async function getAuditLog(id: number, signal?: AbortSignal): Promise<AuditLogDetail> {
  const { data } = await http.get<AuditLog & { [RAW]?: string }>(`/admin/audit-logs/${id}`, {
    signal,
    // Keep the response text next to the parsed body: `extra` is cut out of it unparsed.
    transformResponse: [
      (text: unknown) => {
        if (typeof text !== 'string') return text
        try {
          const body = JSON.parse(text) as { data?: unknown }
          if (body && typeof body === 'object' && body.data && typeof body.data === 'object') (body.data as Record<string, unknown>)[RAW] = text
          return body
        } catch {
          return text
        }
      }
    ]
  })
  const { [RAW]: raw, ...log } = data
  const extra = typeof raw === 'string' ? rawJsonMember(raw, ['data', 'extra']) : null
  // `"extra": null` is an entry without extra, the same as no member at all.
  return { ...log, extraText: extra === null || extra === 'null' ? null : extra }
}

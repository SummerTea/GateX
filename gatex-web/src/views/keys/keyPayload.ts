import type { ApiKey, CreateApiKeyRequest, UpdateApiKeyRequest } from '@/api/types'
import { decodeEntities, formatDate } from '@/components/house'

/** Editable fields as typed by the user (numbers as text). */
export interface FormState {
  name: string
  group_id: number | null
  quota: string
  /** `YYYY-MM-DD` local day, '' = never */
  expires: string
  ip_whitelist: string
  ip_blacklist: string
  rate_limit_5h: string
  rate_limit_1d: string
  rate_limit_7d: string
}

export const blankForm = (): FormState => ({
  name: '',
  group_id: null,
  quota: '',
  expires: '',
  ip_whitelist: '',
  ip_blacklist: '',
  rate_limit_5h: '',
  rate_limit_1d: '',
  rate_limit_7d: ''
})

const numStr = (n: number): string => (n > 0 ? String(n) : '')

/** The backend HTML-escapes names on write, so decode for display and for the prefill. */
export function formFromKey(k: ApiKey): FormState {
  return {
    name: decodeEntities(k.name),
    group_id: k.group_id,
    quota: numStr(k.quota),
    expires: k.expires_at ? formatDate(new Date(k.expires_at)) : '',
    ip_whitelist: (k.ip_whitelist ?? []).join('\n'),
    ip_blacklist: (k.ip_blacklist ?? []).join('\n'),
    rate_limit_5h: numStr(k.rate_limit_5h),
    rate_limit_1d: numStr(k.rate_limit_1d),
    rate_limit_7d: numStr(k.rate_limit_7d)
  }
}

export const lines = (s: string): string[] => s.split('\n').map((x) => x.trim()).filter(Boolean)
export const num = (s: string): number => (s.trim() === '' ? 0 : Number(s))

const startOfDay = (d: Date): number => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** Calendar days from today to the picked `YYYY-MM-DD` day (>= 1). The backend adds N days to *now*. */
export function expiresInDays(day: string, now = new Date()): number {
  const [y, m, d] = day.split('-').map(Number)
  const diff = startOfDay(new Date(y, m - 1, d)) - startOfDay(now)
  return Math.max(1, Math.round(diff / 86400000))
}

/** End of the picked local day as RFC3339 (what `expires_at` carries on update). */
export function endOfDayRFC3339(day: string): string {
  return new Date(`${day}T23:59:59`).toISOString()
}

export function createPayload(f: FormState, now = new Date()): CreateApiKeyRequest {
  return {
    name: f.name.trim(),
    group_id: f.group_id,
    ip_whitelist: lines(f.ip_whitelist),
    ip_blacklist: lines(f.ip_blacklist),
    quota: num(f.quota),
    rate_limit_5h: num(f.rate_limit_5h),
    rate_limit_1d: num(f.rate_limit_1d),
    rate_limit_7d: num(f.rate_limit_7d),
    ...(f.expires ? { expires_in_days: expiresInDays(f.expires, now) } : {})
  }
}

/**
 * Only what the user changed. Re-sending `group_id` would re-run the group-permission check (renaming a
 * key would fail after the group was revoked) and re-sending `expires_at` can silently move or
 * re-activate an expired key, so unchanged fields are never sent.
 */
export function updatePayload(original: FormState, f: FormState): UpdateApiKeyRequest {
  const out: UpdateApiKeyRequest = {}
  if (f.name.trim() !== original.name) out.name = f.name.trim()
  if (f.group_id !== original.group_id) out.group_id = f.group_id
  if (num(f.quota) !== num(original.quota)) out.quota = num(f.quota)
  if (f.expires !== original.expires) out.expires_at = f.expires ? endOfDayRFC3339(f.expires) : ''
  if (JSON.stringify(lines(f.ip_whitelist)) !== JSON.stringify(lines(original.ip_whitelist))) out.ip_whitelist = lines(f.ip_whitelist)
  if (JSON.stringify(lines(f.ip_blacklist)) !== JSON.stringify(lines(original.ip_blacklist))) out.ip_blacklist = lines(f.ip_blacklist)
  for (const k of ['rate_limit_5h', 'rate_limit_1d', 'rate_limit_7d'] as const) {
    if (num(f[k]) !== num(original[k])) out[k] = num(f[k])
  }
  return out
}

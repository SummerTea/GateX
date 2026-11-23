import type { OpsErrorDetail } from '@/api/ops'

/** What upstream's error detail does with the payloads a failure leaves behind (OpsErrorDetailModal.vue, errorDetailResponse.ts). */

/** A payload that says something: not empty, not `[]`, `{}` or `null`. */
export function meaningful(candidate: unknown): string {
  const value = String(candidate ?? '').trim()
  if (!value || value === '[]' || value === '{}' || value.toLowerCase() === 'null') return ''
  return value
}

export type PayloadKey = 'client' | 'upstream_message' | 'upstream_detail' | 'upstream_events'

/** The first thing that explains the failure: the upstream's message, its detail, the gateway's message, then the body. */
export function rootCause(d: OpsErrorDetail | null): string {
  if (!d) return ''
  for (const c of [d.upstream_error_message, d.upstream_error_detail, d.message, d.error_body]) {
    const v = meaningful(c)
    if (v) return v
  }
  return ''
}

/** The payloads worth showing, each once (two fields holding the same text are one section). */
export function payloadSections(d: OpsErrorDetail | null): Array<{ key: PayloadKey; value: string }> {
  if (!d) return []
  const all: Array<{ key: PayloadKey; value: string }> = [
    { key: 'client', value: meaningful(d.error_body) },
    { key: 'upstream_message', value: meaningful(d.upstream_error_message) },
    { key: 'upstream_detail', value: meaningful(d.upstream_error_detail) },
    { key: 'upstream_events', value: meaningful(d.upstream_errors) }
  ]
  return all.filter((s, i) => s.value && all.findIndex((o) => o.value === s.value) === i)
}

/** A string that is itself a JSON object or array (the upstream events keep each call's body this way) is opened. */
function open(value: unknown, depth = 0): unknown {
  if (typeof value === 'string' && depth < 4) {
    const s = value.trim()
    if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
      try {
        return open(JSON.parse(s), depth + 1)
      } catch {
        return value
      }
    }
    return value
  }
  if (Array.isArray(value)) return value.map((v) => open(v, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, open(v, depth + 1)]))
  return value
}

/** JSON is shown indented (a JSON text inside it too); anything else as it came. */
export function pretty(raw: string | undefined): string {
  if (!raw) return '-'
  try {
    return JSON.stringify(open(JSON.parse(raw)), null, 2)
  } catch {
    return raw
  }
}

/** The body of an upstream exchange: its own payload, else the body the gateway kept. */
export function upstreamPreview(d: OpsErrorDetail): string {
  return meaningful(d.upstream_error_detail) || meaningful(d.upstream_errors) || meaningful(d.upstream_error_message) || String(d.error_body ?? '').trim()
}

export const hasModelMapping = (d: OpsErrorDetail | null): boolean => !!d && !!d.requested_model?.trim() && !!d.upstream_model?.trim() && d.requested_model.trim() !== d.upstream_model.trim()
export const displayModel = (d: OpsErrorDetail | null): string => (d ? d.upstream_model?.trim() || d.requested_model?.trim() || d.model?.trim() || '' : '')

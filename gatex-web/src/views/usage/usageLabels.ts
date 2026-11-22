import type { UsageRecord } from '@/api/usageRecords'
import { decodeEntities } from '@/components/house/entities'
import { formatMoney } from '@/components/house/format'
import { i18n } from '@/i18n'

const label = (key: string, fallback: string): string => (i18n.global.te(key) ? i18n.global.t(key) : fallback)

/** 同步 / 流式 / WebSocket ... from `request_type` (falls back to the `stream` flag for old rows). */
export function kindLabel(r: Pick<UsageRecord, 'request_type' | 'stream'>): string {
  const type = r.request_type && r.request_type !== 'unknown' ? r.request_type : r.stream ? 'stream' : 'sync'
  return label(`usage.kind.${type}`, type)
}

/** 余额 / 订阅, with the billing mode when it is not plain token billing. */
export function billingLabel(r: Pick<UsageRecord, 'billing_type' | 'billing_mode'>): string {
  const base = r.billing_type === 1 ? i18n.global.t('usage.billing.subscription') : i18n.global.t('usage.billing.balance')
  const mode = r.billing_mode && r.billing_mode !== 'token' ? label(`usage.mode.${r.billing_mode}`, r.billing_mode) : ''
  return mode ? `${base} · ${mode}` : base
}

/** The key of a record by the name its owner typed (stored html-escaped, see entities.ts); `#id` once the key is gone. */
export function keyLabel(r: Pick<UsageRecord, 'api_key' | 'api_key_id'>): string {
  return r.api_key ? decodeEntities(r.api_key.name) : `#${r.api_key_id}`
}

/** A member by name, else by e-mail; `-` when the member row is gone. */
export function memberLabel(m: { display_name: string; email: string } | null | undefined): string {
  return m ? m.display_name || m.email || '-' : '-'
}

/** `1.2 KB` / `340 字节`: the size of a stored body. */
export function bytesLabel(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '-'
  if (n < 1024) return i18n.global.t('usage.body.bytes', { n })
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}

/** The cost of one call: 6 decimals, a single request is often a fraction of a cent. */
export const rowCost = (n: number): string => formatMoney(n, 6)
/** A cost summed over a range (the stats strip): 4 decimals are enough for a total. */
export const totalCost = (n: number): string => formatMoney(n, 4)

/** `1.23 秒` / `850 毫秒`; empty duration shows `-`. */
export function durationLabel(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '-'
  return ms >= 1000 ? i18n.global.t('usage.sec', { n: (ms / 1000).toFixed(ms >= 10000 ? 1 : 2) }) : i18n.global.t('usage.ms', { n: Math.round(ms) })
}

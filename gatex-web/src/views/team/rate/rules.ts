/**
 * Rule drafts of the policy form, their checks (the server's, ratelimit/rules.go, so a save is never refused for
 * a rule) and how a rule reads.
 */
import { MAX_REQUEST_LIMIT, MAX_TOKEN_LIMIT, MAX_WINDOW_SECONDS, windowParts, type RateRule } from '@/api/ratePolicies'
import { formatNumber } from '@/components/house/format'

export type RuleKind = 'request' | 'token'
export type WindowUnit = 'second' | 'minute' | 'hour'
export const WINDOW_UNITS: readonly WindowUnit[] = ['second', 'minute', 'hour']
const UNIT_SECONDS: Record<WindowUnit, number> = { second: 1, minute: 60, hour: 3600 }

export const maxLimitOf = (kind: RuleKind): number => (kind === 'request' ? MAX_REQUEST_LIMIT : MAX_TOKEN_LIMIT)

export interface RuleDraft {
  limit: string
  value: string
  unit: WindowUnit
}

export const emptyRule = (): RuleDraft => ({ limit: '', value: '1', unit: 'minute' })

/** A stored rule as the form shows it: the largest of 秒 / 分钟 / 小时 that divides its window. */
export function draftOf(r: RateRule): RuleDraft {
  const unit: WindowUnit = r.window_seconds % 3600 === 0 ? 'hour' : r.window_seconds % 60 === 0 ? 'minute' : 'second'
  return { limit: String(r.limit), value: String(r.window_seconds / UNIT_SECONDS[unit]), unit }
}

const int = (s: string): number => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN)

/** NaN when the window is not a positive whole number of its unit. */
export const secondsOf = (d: RuleDraft): number => int(d.value) * UNIT_SECONDS[d.unit]

export interface RuleError {
  limit?: 'invalid'
  window?: 'invalid' | 'duplicate'
}

/** One entry per draft; an empty object = fine. */
export function checkRules(drafts: RuleDraft[], kind: RuleKind): RuleError[] {
  const max = maxLimitOf(kind)
  const seen = new Map<number, number>()
  return drafts.map((d, i) => {
    const e: RuleError = {}
    const limit = int(d.limit)
    if (!(limit >= 1 && limit <= max)) e.limit = 'invalid'
    const s = secondsOf(d)
    if (!(s >= 1 && s <= MAX_WINDOW_SECONDS)) e.window = 'invalid'
    else if (seen.has(s)) e.window = 'duplicate'
    else seen.set(s, i)
    return e
  })
}

export const rulesOf = (drafts: RuleDraft[]): RateRule[] => drafts.map((d) => ({ limit: int(d.limit), window_seconds: secondsOf(d) })).sort((a, b) => a.window_seconds - b.window_seconds)

type T = (key: string, values?: Record<string, unknown>) => string

export function windowText(t: T, seconds: number): string {
  const p = windowParts(seconds)
  return t('rate.windowText', { value: p.value, unit: t(`rate.windowUnit.${p.unit}`) })
}

export const ruleText = (t: T, r: RateRule, kind: RuleKind): string => t('rate.rule', { limit: formatNumber(r.limit), unit: t(`rate.unit.${kind}`), window: windowText(t, r.window_seconds) })

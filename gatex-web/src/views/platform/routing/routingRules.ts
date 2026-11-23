/** Pure rules of the 路由策略 page: the model-routing rule set and which groups may be a fallback of which. */
import type { RoutingGroup } from '@/api/routing'

/** Platforms whose groups apply `model_routing` (the gateway ignores it elsewhere). */
export const ROUTING_PLATFORMS = ['anthropic', 'openai'] as const
/** Platforms that may have a fallback group (the 仅限 Claude Code redirect) and, apart from it, an invalid-request fallback. */
export const FALLBACK_PLATFORMS = ['anthropic'] as const
export const INVALID_FALLBACK_PLATFORMS = ['anthropic', 'antigravity'] as const

export const supportsRouting = (platform: string): boolean => (ROUTING_PLATFORMS as readonly string[]).includes(platform)
export const supportsFallback = (platform: string): boolean => (FALLBACK_PLATFORMS as readonly string[]).includes(platform)
export const supportsInvalidFallback = (g: Pick<RoutingGroup, 'platform' | 'subscription_type'>): boolean => (INVALID_FALLBACK_PLATFORMS as readonly string[]).includes(g.platform) && g.subscription_type !== 'subscription'

/** One rule as edited: a model pattern and the accounts (ids, in the order chosen) it prefers. */
export interface RuleDraft {
  key: number
  pattern: string
  accountIds: number[]
}

let nextKey = 1
export const newRule = (pattern = '', accountIds: number[] = []): RuleDraft => ({ key: nextKey++, pattern, accountIds: [...accountIds] })

export function rulesOf(model_routing: RoutingGroup['model_routing']): RuleDraft[] {
  return Object.entries(model_routing ?? {}).map(([pattern, ids]) => newRule(pattern, ids))
}

export type RuleProblem = 'pattern' | 'duplicate' | 'accounts'

/**
 * What is wrong with each rule (by key). A rule without a pattern or without an account is not silently dropped
 * (the console does, and then sends `null`, which changes nothing): saving is refused until it is fixed or removed.
 */
export function ruleProblems(rules: RuleDraft[]): Map<number, RuleProblem> {
  const out = new Map<number, RuleProblem>()
  const seen = new Set<string>()
  for (const r of rules) {
    const pattern = r.pattern.trim()
    if (!pattern) out.set(r.key, 'pattern')
    else if (seen.has(pattern)) out.set(r.key, 'duplicate')
    else if (r.accountIds.length === 0) out.set(r.key, 'accounts')
    seen.add(pattern)
  }
  return out
}

/** The rule set as the API takes it. No rule is `{}`: that is the only thing that clears (`null` changes nothing). */
export function rulesPayload(rules: RuleDraft[]): Record<string, number[]> {
  return Object.fromEntries(rules.map((r) => [r.pattern.trim(), [...r.accountIds]]))
}

const canonical = (m: Record<string, number[]>): string => JSON.stringify(Object.keys(m).sort().map((k) => [k, m[k]]))

/** The draft is the stored rule set (patterns in any order, accounts in order). */
export const sameRules = (rules: RuleDraft[], stored: RoutingGroup['model_routing']): boolean => canonical(rulesPayload(rules)) === canonical(stored ?? {})

/* ---- fallback candidates ---- */

export type BlockReason = 'claudeCodeOnly' | 'cycle' | 'notAnthropic' | 'subscription' | 'hasOwnInvalid'

export interface Candidate {
  group: RoutingGroup
  /** Why the server would refuse it as the target; null = selectable. */
  blocked: BlockReason | null
}

/** Does following `from`'s fallback chain reach `target`? A loop that does not contain it ends the walk. */
function chainReaches(from: number, target: number, byId: Map<number, RoutingGroup>): boolean {
  const seen = new Set<number>()
  let cur: number | null = from
  while (cur !== null && !seen.has(cur)) {
    if (cur === target) return true
    seen.add(cur)
    cur = byId.get(cur)?.fallback_group_id ?? null
  }
  return false
}

/**
 * Targets for `fallback_group_id` (admin_group.go validateFallbackGroup): not the group itself, not a Claude
 * Code only group (the redirect would loop), and nothing whose own fallback chain leads back here.
 */
export function fallbackCandidates(self: RoutingGroup, all: RoutingGroup[]): Candidate[] {
  const byId = new Map(all.map((g) => [g.id, g]))
  return all
    .filter((g) => g.id !== self.id)
    .map((g) => ({ group: g, blocked: g.claude_code_only ? 'claudeCodeOnly' : chainReaches(g.id, self.id, byId) ? 'cycle' : null }) as Candidate)
}

/** Targets for `fallback_group_id_on_invalid_request` (validateFallbackGroupOnInvalidRequest): a plain Anthropic group without a fallback of its own kind. */
export function invalidFallbackCandidates(self: RoutingGroup, all: RoutingGroup[]): Candidate[] {
  return all
    .filter((g) => g.id !== self.id)
    .map((g) => ({ group: g, blocked: g.platform !== 'anthropic' ? 'notAnthropic' : g.subscription_type === 'subscription' ? 'subscription' : g.fallback_group_id_on_invalid_request !== null ? 'hasOwnInvalid' : null }) as Candidate)
}

/** Pure rules of the 路由策略 page: the model-routing rule set and which groups may be a fallback of which. */
import type { RoutingGroup, SchedulingAccount } from '@/api/routing'

/** Platforms whose groups apply `model_routing` (the gateway ignores it elsewhere). */
export const ROUTING_PLATFORMS = ['anthropic', 'openai'] as const
/** Composite groups apply `model_routing` too, but are edited in the console. */
export const COMPOSITE_PLATFORM = 'composite'
/** Platforms that may have a fallback group (the 仅限 Claude Code redirect) and, apart from it, an invalid-request fallback. */
export const FALLBACK_PLATFORMS = ['anthropic'] as const
export const INVALID_FALLBACK_PLATFORMS = ['anthropic', 'antigravity'] as const

export const supportsRouting = (platform: string): boolean => (ROUTING_PLATFORMS as readonly string[]).includes(platform)
export const supportsFallback = (platform: string): boolean => (FALLBACK_PLATFORMS as readonly string[]).includes(platform)
export const supportsInvalidFallback = (g: Pick<RoutingGroup, 'platform' | 'subscription_type'>): boolean => (INVALID_FALLBACK_PLATFORMS as readonly string[]).includes(g.platform) && g.subscription_type !== 'subscription'

/**
 * May this account be named in a rule of a group of `platform`? Its own platform's accounts always; an Anthropic
 * group's scheduling also takes the Antigravity accounts that have mixed scheduling on (gateway_scheduling.go).
 */
export const eligibleForRule = (a: Pick<SchedulingAccount, 'platform' | 'mixed_scheduling'>, platform: string): boolean =>
  a.platform === platform || (platform === 'anthropic' && a.platform === 'antigravity' && a.mixed_scheduling === true)

/** One rule as edited: a model pattern and the accounts (ids, in the order chosen) it prefers. */
export interface RuleDraft {
  key: number
  pattern: string
  accountIds: number[]
}

let nextKey = 1
export const newRule = (pattern = '', accountIds: number[] = []): RuleDraft => ({ key: nextKey++, pattern, accountIds: [...accountIds] })

/** The stored keys are kept as they are (not trimmed), so an untouched rule set is not a change. */
export function rulesOf(model_routing: RoutingGroup['model_routing']): RuleDraft[] {
  return Object.entries(model_routing ?? {}).map(([pattern, ids]) => newRule(pattern, ids))
}

export type RuleProblem = 'pattern' | 'wildcard' | 'duplicate' | 'accounts'

/**
 * What is wrong with each rule (by key). A rule without a pattern or without an account is not silently dropped
 * (the console does, and then sends `null`, which changes nothing): saving is refused until it is fixed or removed.
 * The gateway matches a `*` only at the end of a pattern (group.go matchModelPattern).
 */
export function ruleProblems(rules: RuleDraft[]): Map<number, RuleProblem> {
  const out = new Map<number, RuleProblem>()
  const seen = new Set<string>()
  for (const r of rules) {
    const pattern = r.pattern.trim()
    if (!pattern) out.set(r.key, 'pattern')
    else if (pattern.slice(0, -1).includes('*')) out.set(r.key, 'wildcard')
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

/** A rule set in one comparable form (patterns in any order, accounts in order). */
export const canonicalRules = (m: Record<string, number[]> | null | undefined): string => JSON.stringify(Object.keys(m ?? {}).sort().map((k) => [k, (m ?? {})[k]]))

/**
 * The draft is the stored rule set. Patterns are compared trimmed (the page sends them trimmed, so a space typed or
 * left at an end is no change), and an unchanged set is never sent, so a stored key keeps its spaces.
 */
export const sameRules = (rules: RuleDraft[], stored: RoutingGroup['model_routing']): boolean =>
  canonicalRules(Object.fromEntries(rules.map((r) => [r.pattern.trim(), r.accountIds]))) === canonicalRules(Object.fromEntries(Object.entries(stored ?? {}).map(([k, v]) => [k.trim(), v])))

/* ---- fallback candidates ---- */

export type BlockReason = 'claudeCodeOnly' | 'cycle' | 'dangling' | 'notAnthropic' | 'inactive' | 'subscription' | 'hasOwnInvalid'

export interface Candidate {
  group: RoutingGroup
  /** Why the server (or the console) would not take it as the target; null = selectable. */
  blocked: BlockReason | null
}

/**
 * Follows `target`'s fallback chain as the server does (validateFallbackGroup): a group seen twice or the group
 * itself is a loop, a group that is not there is an error. Returns what would make the server refuse.
 */
export function chainProblem(target: number, self: number, byId: Map<number, RoutingGroup>): 'cycle' | 'dangling' | null {
  const seen = new Set<number>()
  let cur = target
  for (;;) {
    if (seen.has(cur) || cur === self) return 'cycle'
    seen.add(cur)
    const g = byId.get(cur)
    if (!g) return 'dangling'
    if (g.fallback_group_id === null) return null
    cur = g.fallback_group_id
  }
}

/**
 * Targets for `fallback_group_id`. The server refuses the group itself, a loop, a missing group and a Claude Code
 * only target; the console also offers only active Anthropic groups, and so does this page.
 */
export function fallbackCandidates(self: RoutingGroup, all: RoutingGroup[]): Candidate[] {
  const byId = new Map(all.map((g) => [g.id, g]))
  return all
    .filter((g) => g.id !== self.id)
    .map((g) => {
      const chain = chainProblem(g.id, self.id, byId)
      const blocked: BlockReason | null = g.claude_code_only ? 'claudeCodeOnly' : chain ?? (g.platform !== 'anthropic' ? 'notAnthropic' : g.status !== 'active' ? 'inactive' : null)
      return { group: g, blocked }
    })
}

/** Targets for `fallback_group_id_on_invalid_request`: an active, plain Anthropic group without an invalid-request fallback of its own. */
export function invalidFallbackCandidates(self: RoutingGroup, all: RoutingGroup[]): Candidate[] {
  return all
    .filter((g) => g.id !== self.id)
    .map((g) => {
      const blocked: BlockReason | null =
        g.platform !== 'anthropic' ? 'notAnthropic' : g.status !== 'active' ? 'inactive' : g.subscription_type === 'subscription' ? 'subscription' : g.fallback_group_id_on_invalid_request !== null ? 'hasOwnInvalid' : null
      return { group: g, blocked }
    })
}

/** The groups whose invalid-request fallback is `id`: giving `id` one of its own makes every later update of those groups fail. */
export const invalidFallbackUsers = (id: number, all: RoutingGroup[]): RoutingGroup[] => all.filter((g) => g.fallback_group_id_on_invalid_request === id)

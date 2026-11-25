import { describe, expect, it } from 'vitest'
import type { RoutingGroup } from '@/api/routing'
import { canonicalRules, chainProblem, eligibleForRule, fallbackCandidates, invalidFallbackCandidates, invalidFallbackUsers, newRule, ruleProblems, rulesOf, rulesPayload, sameRules } from '../routing/routingRules'

const g = (id: number, over: Partial<RoutingGroup> = {}): RoutingGroup => ({
  id,
  name: `g${id}`,
  platform: 'anthropic',
  rate_multiplier: 1,
  is_exclusive: false,
  status: 'active',
  subscription_type: 'standard',
  rpm_limit: 0,
  claude_code_only: false,
  fallback_group_id: null,
  fallback_group_id_on_invalid_request: null,
  model_routing: null,
  model_routing_enabled: false,
  ...over
})
const byId = (list: RoutingGroup[]) => new Map(list.map((x) => [x.id, x]))
const blockedOf = (list: ReturnType<typeof fallbackCandidates>) => Object.fromEntries(list.map((c) => [c.group.id, c.blocked]))

describe('fallback chains as the server follows them', () => {
  it('a chain that reaches the group itself, several hops away, is a loop', () => {
    const all = [g(1), g(2, { fallback_group_id: 3 }), g(3, { fallback_group_id: 4 }), g(4, { fallback_group_id: 1 })]
    expect(chainProblem(2, 1, byId(all))).toBe('cycle')
    expect(chainProblem(4, 1, byId(all))).toBe('cycle')
    expect(blockedOf(fallbackCandidates(all[0], all))).toEqual({ 2: 'cycle', 3: 'cycle', 4: 'cycle' })
  })

  it('a loop that does not pass through the group is refused too (the server sees a group twice)', () => {
    const all = [g(1), g(2, { fallback_group_id: 3 }), g(3, { fallback_group_id: 2 })]
    expect(chainProblem(2, 1, byId(all))).toBe('cycle')
    expect(blockedOf(fallbackCandidates(all[0], all))).toEqual({ 2: 'cycle', 3: 'cycle' })
  })

  it('a chain that ends in a group that is not there is refused, a chain that ends is fine', () => {
    const all = [g(1), g(2, { fallback_group_id: 99 }), g(3, { fallback_group_id: 4 }), g(4)]
    expect(chainProblem(2, 1, byId(all))).toBe('dangling')
    expect(chainProblem(3, 1, byId(all))).toBeNull()
    expect(chainProblem(99, 1, byId(all))).toBe('dangling')
  })

  it('Claude Code only, other platforms and inactive groups are not offered; the group itself is not listed', () => {
    const all = [g(1), g(2, { claude_code_only: true }), g(3, { platform: 'openai' }), g(4, { status: 'inactive' }), g(5, { subscription_type: 'subscription' }), g(6)]
    expect(blockedOf(fallbackCandidates(all[0], all))).toEqual({ 2: 'claudeCodeOnly', 3: 'notAnthropic', 4: 'inactive', 5: null, 6: null })
  })
})

describe('invalid-request fallback targets', () => {
  it('only active, plain Anthropic groups that have none of their own', () => {
    const all = [g(1), g(2, { platform: 'antigravity' }), g(3, { status: 'inactive' }), g(4, { subscription_type: 'subscription' }), g(5, { fallback_group_id_on_invalid_request: 6 }), g(6)]
    expect(blockedOf(invalidFallbackCandidates(all[0], all))).toEqual({ 2: 'notAnthropic', 3: 'inactive', 4: 'subscription', 5: 'hasOwnInvalid', 6: null })
  })

  it('who uses a group as theirs', () => {
    const all = [g(1), g(2, { fallback_group_id_on_invalid_request: 1 }), g(3, { fallback_group_id_on_invalid_request: 1 }), g(4, { fallback_group_id_on_invalid_request: 2 })]
    expect(invalidFallbackUsers(1, all).map((x) => x.id)).toEqual([2, 3])
    expect(invalidFallbackUsers(3, all)).toEqual([])
  })
})

describe('rules', () => {
  it('a * only at the end, a pattern and an account are needed, a repeat is refused', () => {
    const rules = [newRule('a*', [1]), newRule('*a', [1]), newRule('a*b*', [1]), newRule('', [1]), newRule('c', []), newRule(' a* ', [2])]
    const problems = ruleProblems(rules)
    expect([...problems.entries()].map(([k, v]) => [rules.findIndex((r) => r.key === k), v])).toEqual([
      [1, 'wildcard'],
      [2, 'wildcard'],
      [3, 'pattern'],
      [4, 'accounts'],
      [5, 'duplicate']
    ])
  })

  it('no rule is {} (the only value that clears), and the patterns go out trimmed', () => {
    expect(rulesPayload([])).toEqual({})
    expect(rulesPayload([newRule(' x* ', [3, 1])])).toEqual({ 'x*': [3, 1] })
  })

  it('patterns are compared trimmed, so a space at an end is no change; order of rules does not matter, order of accounts does', () => {
    const stored = { ' a* ': [1], b: [2, 3] }
    expect(sameRules(rulesOf(stored), stored)).toBe(true)
    expect(rulesOf(stored).map((r) => r.pattern)).toEqual([' a* ', 'b']) // the stored key itself is kept
    expect(sameRules([newRule('b', [2, 3]), newRule(' a* ', [1])], stored)).toBe(true)
    expect(sameRules([newRule('b', [2, 3]), newRule('a*', [1])], stored)).toBe(true)
    expect(sameRules([newRule('b ', [2, 3]), newRule(' a* ', [1])], stored)).toBe(true)
    expect(sameRules([newRule('b', [3, 2]), newRule(' a* ', [1])], stored)).toBe(false)
    expect(sameRules([newRule('c', [2, 3]), newRule(' a* ', [1])], stored)).toBe(false)
    expect(sameRules([], null)).toBe(true)
    expect(sameRules([], {})).toBe(true)
    expect(canonicalRules(null)).toBe(canonicalRules({}))
  })
})

describe('which accounts a rule may name', () => {
  it('the platform of the group; Antigravity with mixed scheduling for an Anthropic group only', () => {
    expect(eligibleForRule({ platform: 'openai' }, 'openai')).toBe(true)
    expect(eligibleForRule({ platform: 'anthropic' }, 'openai')).toBe(false)
    expect(eligibleForRule({ platform: 'antigravity', mixed_scheduling: true }, 'anthropic')).toBe(true)
    expect(eligibleForRule({ platform: 'antigravity', mixed_scheduling: false }, 'anthropic')).toBe(false)
    expect(eligibleForRule({ platform: 'antigravity', mixed_scheduling: true }, 'openai')).toBe(false)
  })
})

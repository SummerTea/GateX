import { defineStore } from 'pinia'
import { computed } from 'vue'
import type { Membership } from '@/api/types'
import { useSessionStore } from './session'

export interface TeamOption {
  membership: Membership
  /** Indentation level relative to the shallowest team the person belongs to. */
  indent: number
}

function pathSegments(path: string): number[] {
  return path.split('/').filter(Boolean).map(Number)
}

function comparePath(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return a.length - b.length
}

/** Order memberships so parents precede children, and indent by `team.path` depth. */
export function buildTeamOptions(memberships: Membership[]): TeamOption[] {
  const rows = memberships.map((m) => ({ m, seg: pathSegments(m.team.path) }))
  if (rows.length === 0) return []
  const minDepth = Math.min(...rows.map((r) => r.seg.length))
  return rows
    .sort((x, y) => comparePath(x.seg, y.seg))
    .map((r) => ({ membership: r.m, indent: r.seg.length - minDepth }))
}

export const useTeamStore = defineStore('team', () => {
  const session = useSessionStore()
  const options = computed(() => buildTeamOptions(session.memberships))
  const current = computed(() => session.member)

  return { options, current }
})

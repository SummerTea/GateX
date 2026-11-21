import { computed } from 'vue'
import { listTeams } from '@/api/team'
import type { TeamListItem } from '@/api/types'
import { useAsyncResource } from './useAsyncResource'

/** The teams of the actor's scope (GET /gatex/team/teams, ordered by depth then id) with load / error / reload. */
export function useTeamScope() {
  const res = useAsyncResource((signal) => listTeams(signal))
  const teams = computed<TeamListItem[]>(() => res.data.value ?? [])
  const byId = computed(() => new Map(teams.value.map((x) => [x.id, x])))
  return { ...res, teams, byId }
}

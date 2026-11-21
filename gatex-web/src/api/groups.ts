/** Groups the current member may bind to a key (mirrors frontend/src/api/groups.ts getAvailable). */
import { http } from './http'
import type { Group } from './types'

export async function getAvailableGroups(signal?: AbortSignal): Promise<Group[]> {
  const { data } = await http.get<Group[]>('/groups/available', { signal })
  return data
}

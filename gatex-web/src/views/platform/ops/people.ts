import { ref } from 'vue'
import type { ResolvedNativeUser } from '@/api/admin'
import { createNativeResolver } from '@/composables/nativeUsers'

/**
 * Upstream's ops rows name the upstream user by a synthetic address (`<team code>-<e-mail>`). The people behind
 * the ids on a page are looked up through the native-user resolver (the same as 调用明细): one request per
 * page of ids, de-duplicated, answered ids not asked again. When the lookup fails the rows keep the upstream
 * address (marked as such) and `failed` says so, so the page can tell it instead of passing the address off as a person.
 */
export function useOpsPeople() {
  const resolver = createNativeResolver()
  const people = ref(new Map<number, ResolvedNativeUser>())
  const failed = ref(false)

  async function resolve(ids: Array<number | null | undefined>, signal?: AbortSignal): Promise<void> {
    try {
      const found = await resolver.resolve(ids, signal)
      const next = new Map(people.value)
      for (const [id, who] of found) if (who) next.set(id, who)
      people.value = next
      failed.value = false
    } catch (e) {
      if (signal?.aborted) return
      failed.value = true
    }
  }
  return { people, failed, resolve }
}

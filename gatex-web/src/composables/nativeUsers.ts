import { RESOLVE_MAX_IDS, resolveNativeUsers, type ResolvedNativeUser } from '@/api/admin'

/** How long an answer is trusted: a person renamed or moved shows up within this time without a reload. */
export const RESOLVE_TTL_MS = 5 * 60 * 1000

/**
 * Who is behind an upstream user id (platform administrator only): the person and the team of the member
 * row, by GET /gatex/admin/native-users/resolve.
 *
 * One resolver per page view. A page hands it all the ids it shows at once: they are de-duplicated, ids
 * answered within the last RESOLVE_TTL_MS are not asked again, and the rest goes out in requests of at most
 * RESOLVE_MAX_IDS ids (the server's limit), one after the other. A list page of 20 rows is one request; an
 * export page of 1000 rows is at most five. There is never a request per row.
 * An id the server does not know (an upstream user that is no GateX member row, e.g. made in the console)
 * resolves to null; the caller shows the upstream e-mail for it, labelled as such.
 */
export function createNativeResolver() {
  /** `who` null = asked, and unknown to GateX. `at` = when it was answered. */
  const cache = new Map<number, { who: ResolvedNativeUser | null; at: number }>()
  const fresh = (id: number, now: number): boolean => {
    const hit = cache.get(id)
    return !!hit && now - hit.at < RESOLVE_TTL_MS
  }

  async function resolve(ids: Array<number | null | undefined>, signal?: AbortSignal): Promise<Map<number, ResolvedNativeUser | null>> {
    const wanted = [...new Set(ids.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0))]
    const now = Date.now()
    const missing = wanted.filter((id) => !fresh(id, now))
    for (let i = 0; i < missing.length; i += RESOLVE_MAX_IDS) {
      const batch = missing.slice(i, i + RESOLVE_MAX_IDS)
      const res = await resolveNativeUsers(batch, signal)
      const at = Date.now()
      const known = new Set<number>()
      for (const r of res.resolved) {
        cache.set(r.native_user_id, { who: r, at })
        known.add(r.native_user_id)
      }
      // Whatever was asked and not resolved is unknown (the server lists it in `unknown`).
      for (const id of batch) if (!known.has(id)) cache.set(id, { who: null, at })
    }
    return new Map(wanted.map((id) => [id, cache.get(id)?.who ?? null]))
  }

  return { resolve, get: (id: number): ResolvedNativeUser | null => cache.get(id)?.who ?? null }
}

export type NativeResolver = ReturnType<typeof createNativeResolver>

/** The name to show for a resolved member: the display name, else the real e-mail. */
export const resolvedName = (r: ResolvedNativeUser): string => r.person.display_name || r.person.email

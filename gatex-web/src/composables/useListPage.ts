import axios from 'axios'
import { computed, onBeforeUnmount, reactive, ref, watch, type Ref } from 'vue'
import { isNavigationFailure, NavigationFailureType, useRoute, useRouter, type LocationQuery, type LocationQueryRaw } from 'vue-router'
import { errorMessage } from '@/api/errors'
import { getPersistedPageSize, normalizeTablePageSize, setPersistedPageSize, useToast } from '@/components/base'
import { sameValue, type FieldMap, type FilterValues, type RawQuery } from './listFields'

export type SortOrder = 'asc' | 'desc'
export interface SortState {
  by: string
  order: SortOrder
}

export interface ListQuery<F extends FieldMap> {
  page: number
  pageSize: number
  /** Applied (committed) filters, never the draft. */
  filters: FilterValues<F>
  /** `{by:'',order:'desc'}` when `sort` is not configured. */
  sort: SortState
  signal: AbortSignal
}

export interface UseListPageOptions<F extends FieldMap, T, X = never> {
  /** Filter name -> codec (see listFields.ts). The name is also the URL key. */
  fields: F
  /** `extra` is whatever else the response carries (totals, a summary); it is kept only for the accepted response. */
  fetch: (q: ListQuery<F>) => Promise<{ items: T[]; total: number; extra?: X }>
  /** Sortable columns the backend accepts, and the default order. Mirrored to `sort_by` / `sort_order`. */
  sort?: { allowed: readonly string[]; default: SortState }
  /** Mirror state into the URL query (default true). */
  syncUrl?: boolean
  /** Load on setup (default true). */
  immediate?: boolean
  /** Also toast request errors (default false: the inline error state is enough). */
  toastOnError?: boolean
  /** Query keys that are not list state but must survive URL normalisation (default `['tab']`). */
  keepKeys?: string[]
}

const PAGE_SIZE_DEFAULT = normalizeTablePageSize(undefined)
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const isCanceled = (e: unknown): boolean => axios.isCancel(e) || (e as { code?: string } | null)?.code === 'ERR_CANCELED'
/** User-facing text: translated by the backend's machine code when known, else the server message. */
const messageOf = (e: unknown): string => errorMessage(e, String(e))

function flatten(q: LocationQuery): RawQuery {
  const out: RawQuery = {}
  for (const [k, v] of Object.entries(q)) {
    const list = Array.isArray(v) ? v : [v]
    out[k] = list.filter((x): x is string => typeof x === 'string')
  }
  return out
}

/**
 * Filters + sort + pagination + loading + error state of a list page, mirrored into the URL.
 *
 * - One request per action (search / apply / reset / setPage / setPageSize / setSort / reload); only the
 *   latest request may write state and earlier ones are aborted.
 * - Filters are edited as a draft (`filters`) and committed to `applied` (and the URL) by search()/reset(),
 *   or per field by apply(patch) (selects "search on change").
 * - The URL is parsed with the codecs (invalid input -> default) and immediately re-written in
 *   canonical form. Page changes `push` (Back returns to the previous page), everything else `replace`s.
 * - Previous rows stay in `items` while a refetch is pending.
 */
export function useListPage<F extends FieldMap, T, X = never>(opts: UseListPageOptions<F, T, X>) {
  type V = FilterValues<F>
  const route = useRoute()
  const router = useRouter()
  const toast = useToast()
  const sync = opts.syncUrl !== false
  const names = Object.keys(opts.fields) as Array<keyof F & string>
  const keep = opts.keepKeys ?? ['tab']
  const sortCfg = opts.sort
  const ownedKeys = new Set<string>([...names.flatMap((n) => opts.fields[n].keys(n)), 'page', 'page_size', 'sort_by', 'sort_order'])
  const recordPath = route.matched[route.matched.length - 1]?.path

  const defaults = (): V => Object.fromEntries(names.map((n) => [n, clone(opts.fields[n].default)])) as V
  const defaultSort = (): SortState => (sortCfg ? { ...sortCfg.default } : { by: '', order: 'desc' })

  function parse(q: LocationQuery) {
    const raw = flatten(q)
    const filters = Object.fromEntries(names.map((n) => [n, opts.fields[n].parse(n, raw)])) as V
    const pageRaw = raw.page?.[0]
    const page = pageRaw !== undefined && /^\d+$/.test(pageRaw) && Number(pageRaw) > 0 ? Math.min(Number(pageRaw), 1_000_000) : 1
    const sizeRaw = raw.page_size?.[0]
    const pageSize = sizeRaw !== undefined ? normalizeTablePageSize(/^\d+$/.test(sizeRaw) ? Number(sizeRaw) : NaN) : getPersistedPageSize()
    const sort = defaultSort()
    if (sortCfg) {
      const by = raw.sort_by?.[0]
      const order = raw.sort_order?.[0]
      if (by !== undefined && sortCfg.allowed.includes(by)) {
        sort.by = by
        sort.order = order === 'asc' || order === 'desc' ? order : sortCfg.default.order
      }
    }
    return { filters, page, pageSize, sort }
  }

  const initial = sync ? parse(route.query) : { filters: defaults(), page: 1, pageSize: getPersistedPageSize(), sort: defaultSort() }

  const filters = reactive(clone(initial.filters)) as V
  const applied = ref(clone(initial.filters)) as Ref<V>
  const page = ref(initial.page)
  const pageSize = ref(initial.pageSize)
  const sort = ref<SortState>({ ...initial.sort })
  const items = ref<T[]>([]) as Ref<T[]>
  const total = ref(0)
  const extra = ref<X | null>(null) as Ref<X | null>
  const loading = ref(opts.immediate !== false)
  const error = ref<string | null>(null)
  const selectedIds = ref<Array<string | number>>([])

  const filtered = computed(() => names.some((n) => !sameValue(applied.value[n], opts.fields[n].default)))

  let seq = 0
  let controller: AbortController | null = null
  let disposed = false
  /** Canonical queries written by this composable that the route watcher has not seen yet. */
  let ownWrites: string[] = []
  /** The query the URL is (or is about to be) at; avoids comparing against a route that has not caught up. */
  let intended = ''
  let nav: Promise<unknown> = Promise.resolve()
  let inFlight = 0
  /** A navigation to another route has started: stop writing our query. */
  let leaving = false
  const offBefore = router.beforeEach((to) => {
    if (to.matched[to.matched.length - 1]?.path !== recordPath) leaving = true
  })
  const offAfter = router.afterEach((to, _from, failure) => {
    // A cancelled navigation was superseded by a newer one; that one decides.
    if (failure && isNavigationFailure(failure, NavigationFailureType.cancelled)) return
    leaving = !failure && to.matched[to.matched.length - 1]?.path !== recordPath
  })

  const ser = (q: LocationQueryRaw) => JSON.stringify(Object.keys(q).sort().map((k) => [k, q[k]]))

  function canonical(): LocationQueryRaw {
    const q: Record<string, string> = {}
    for (const n of names) Object.assign(q, opts.fields[n].serialise(n, applied.value[n]))
    if (page.value !== 1) q.page = String(page.value)
    if (pageSize.value !== PAGE_SIZE_DEFAULT) q.page_size = String(pageSize.value)
    if (sortCfg && (sort.value.by !== sortCfg.default.by || sort.value.order !== sortCfg.default.order)) {
      q.sort_by = sort.value.by
      q.sort_order = sort.value.order
    }
    for (const k of keep) {
      const v = route.query[k]
      if (v !== undefined && v !== null && !ownedKeys.has(k)) q[k] = Array.isArray(v) ? String(v[0]) : String(v)
    }
    return q
  }

  /** Write the canonical query if the URL differs. `push` only for page changes. */
  function writeUrl(mode: 'push' | 'replace') {
    if (!sync || disposed) return
    const next = canonical()
    const key = ser(next)
    if (key === intended) return
    intended = key
    ownWrites.push(key)
    const location = { path: route.path, query: next }
    const run = () => (mode === 'push' ? router.push(location) : router.replace(location))
    // Another navigation (to a different route, or after unmount) must never be overwritten by a queued write.
    const stale = () => disposed || leaving || route.path !== location.path
    inFlight++
    const done = () => {
      inFlight--
    }
    if (inFlight === 1) {
      // Nothing pending: navigate now, so a navigation the caller starts right after supersedes this one.
      nav = run().catch(() => undefined).finally(done)
    } else {
      // Chained: a newer push would cancel the previous one before it commits, and the history entry
      // for that page would never exist.
      nav = nav.then(() => (stale() ? undefined : run())).catch(() => undefined).finally(done)
    }
  }

  async function load(): Promise<void> {
    if (disposed) return
    const id = ++seq
    controller?.abort()
    controller = new AbortController()
    loading.value = true
    error.value = null
    selectedIds.value = []
    try {
      const res = await opts.fetch({
        page: page.value,
        pageSize: pageSize.value,
        filters: clone(applied.value),
        sort: { ...sort.value },
        signal: controller.signal
      })
      if (id !== seq || disposed) return
      const last = Math.max(1, Math.ceil(res.total / pageSize.value))
      // The page vanished (last row of the last page deleted): move to the real last page. `last < page`
      // keeps an inconsistent backend (empty page, total > 0) from looping.
      if (res.items.length === 0 && res.total > 0 && last < page.value) {
        page.value = last
        writeUrl('replace')
        return load()
      }
      items.value = res.items
      total.value = res.total
      extra.value = res.extra ?? null
      loading.value = false
    } catch (e) {
      if (id !== seq || disposed || isCanceled(e)) return
      items.value = []
      total.value = 0
      extra.value = null
      error.value = messageOf(e)
      loading.value = false
      if (opts.toastOnError) toast.error(error.value)
    }
  }

  function search() {
    applied.value = clone(filters) as V
    page.value = 1
    writeUrl('replace')
    return load()
  }

  /**
   * Set `patch` and commit the whole current draft at once (selects search on change). Committing every
   * field keeps what the filter bar shows and what the results were fetched with in agreement.
   */
  function apply(patch: Partial<V>) {
    Object.assign(filters, clone(patch))
    applied.value = clone(filters) as V
    page.value = 1
    writeUrl('replace')
    return load()
  }

  /** Restore every filter to its default and reload. `keep` names filters that stay as they are (e.g. a team picker). */
  function reset(keep: Array<keyof V & string> = []) {
    const d = defaults()
    for (const k of keep) delete d[k]
    Object.assign(filters, d)
    return search()
  }

  function setPage(p: number) {
    if (p === page.value) return Promise.resolve()
    page.value = p
    writeUrl('push')
    return load()
  }

  function setPageSize(size: number) {
    if (size === pageSize.value) return Promise.resolve()
    pageSize.value = size
    setPersistedPageSize(size)
    page.value = 1
    writeUrl('replace')
    return load()
  }

  /** Sort by a column; without `order`, toggles asc/desc when it is already the sort column. */
  function setSort(by: string, order?: SortOrder) {
    if (sortCfg && !sortCfg.allowed.includes(by)) return Promise.resolve()
    sort.value = { by, order: order ?? (sort.value.by === by && sort.value.order === 'asc' ? 'desc' : 'asc') }
    page.value = 1
    writeUrl('replace')
    return load()
  }

  /** Re-run the current query (after a mutation, or the retry button). */
  const reload = () => load()

  const setSelected = (ids: Array<string | number>) => (selectedIds.value = ids)
  const clearSelection = () => (selectedIds.value = [])

  // Back/forward, a deep link, or `route.params` changing while this page stays mounted.
  const stop = watch(
    () => [ser(route.query as LocationQueryRaw), JSON.stringify(route.params)],
    () => {
      if (!sync || disposed || route.matched[route.matched.length - 1]?.path !== recordPath) return
      const key = ser(route.query as LocationQueryRaw)
      const own = ownWrites.indexOf(key)
      if (own !== -1) {
        ownWrites = ownWrites.slice(own + 1)
        return
      }
      ownWrites = []
      intended = key
      const next = parse(route.query)
      Object.assign(filters, clone(next.filters))
      applied.value = clone(next.filters) as V
      page.value = next.page
      pageSize.value = next.pageSize
      sort.value = next.sort
      writeUrl('replace')
      void load()
    }
  )

  onBeforeUnmount(() => {
    disposed = true
    offBefore()
    offAfter()
    stop()
    seq++
    controller?.abort()
  })

  // Re-write the URL in canonical form (cleans bad / repeated / unknown keys).
  intended = ser(route.query as LocationQueryRaw)
  writeUrl('replace')
  if (opts.immediate !== false) void load()

  return {
    filters,
    applied,
    page,
    pageSize,
    sort,
    items,
    total,
    extra,
    loading,
    error,
    filtered,
    selectedIds,
    search,
    apply,
    reset,
    setPage,
    setPageSize,
    setSort,
    reload,
    setSelected,
    clearSelection
  }
}

import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import type { PlatformModelStat, PlatformTrendPoint } from '@/api/adminDashboard'
import { getLatencySummary, getLatencyTrend, type LatencySummary, type LatencyTrend } from '@/api/dashboardAdmin'
import { loaded, type Loaded } from '@/views/platform/ops/loaded'
import { sumModels, trendRows, type TokenTotals, type TrendRow } from './dashboardMetrics'
import { bucketKeys, gatexWindow, hourlyAllowed, localInput, rangeFromQuery, rollingRange, windowTrend, type DashRange, type Granularity } from './dashboardRange'
import { readModels, readTrend } from './dashboardSources'
import { idlePanel, runPanel, type PanelView } from './panel'

/** What a drill-down page narrows the whole platform to: a user, a model, or both. */
export interface DrillScope {
  user_id?: number
  model?: string
}

/** The figures of the window with the per-minute rates the overview shows. */
export type DrillTotals = TokenTotals & { rpm: number; tpm: number }

/**
 * The data of a drill-down page (model, user, user x model): the window and granularity (kept in the address with
 * `extraQuery`), the overview figures, the three trends and, for a user, the model split. Every block reads and
 * fails on its own.
 *
 * The overview is the sum of the model split of the scope (GateX's /models, read to the minute: exactly the window's
 * figures), and its per-minute rates are those sums over the window's minutes. The trends follow the chosen
 * granularity and, for a user, the chosen API key (the key narrows the trends only). A trend asked before and not
 * refreshed since is not asked again.
 */
export function useDrill(o: { scope: () => DrillScope; keyId?: () => number; enabled?: () => boolean; extraQuery?: () => Record<string, string> }) {
  const { t } = useI18n()
  const route = useRoute()
  const router = useRouter()

  const range = ref<DashRange>(rangeFromQuery(route.query))
  const q = route.query.granularity
  const granularity = ref<Granularity>(String(Array.isArray(q) ? q[0] : q) !== 'day' && hourlyAllowed(range.value) ? 'hour' : 'day')
  const keyId = (): number => o.keyId?.() ?? 0

  /** The window as every page of the dashboard keeps it in its address (a drill-down always names it). */
  const windowQuery = (): { start: string; end: string; granularity: Granularity } => ({ start: localInput(range.value.start), end: localInput(range.value.end), granularity: granularity.value })
  watch(
    [range, granularity, () => JSON.stringify(o.extraQuery?.() ?? {})],
    () => void router.replace({ query: { ...(o.extraQuery?.() ?? {}), ...windowQuery() } }),
    { immediate: true }
  )

  const models = reactive(loaded<PlatformModelStat[]>())
  const chart = reactive(loaded<PlatformTrendPoint[]>())
  const summary = reactive(loaded<LatencySummary>())
  const latTrend = reactive(loaded<LatencyTrend>())
  const panels = (): Array<Loaded<unknown>> => [models, chart, summary, latTrend]
  const busy = computed(() => panels().some((p) => p.loading))
  const failed = (): string => t('house.list.loadFailed')

  const trendCache = new Map<string, PlatformTrendPoint[]>()
  const latCache = new Map<string, LatencyTrend>()
  const memoKey = (): string => `${range.value.start.getTime()}~${range.value.end.getTime()}|${JSON.stringify(o.scope())}|${keyId()}|${granularity.value}`
  const keyScope = () => (keyId() ? { api_key_id: keyId() } : {})

  const loadModels = () => runPanel(models, (s) => readModels(range.value, o.scope(), s), failed())
  const loadChart = () => runPanel(chart, (s) => readTrend(range.value, { ...o.scope(), ...keyScope() }, granularity.value, s), failed(), { cache: trendCache, key: memoKey() })
  const loadSummary = () => runPanel(summary, (s) => getLatencySummary({ ...gatexWindow(range.value), ...o.scope() }, s), failed())
  const loadLatTrend = () => runPanel(latTrend, (s) => getLatencyTrend({ ...gatexWindow(range.value), ...o.scope(), ...keyScope(), granularity: granularity.value }, s), failed(), { cache: latCache, key: memoKey() })

  /** A page asked about something it does not have (no model in its address) reads nothing. */
  const on = (): boolean => o.enabled?.() ?? true
  function loadAll(): void {
    if (!on()) {
      panels().forEach(idlePanel)
      return
    }
    void loadModels()
    void loadChart()
    void loadSummary()
    void loadLatTrend()
  }
  loadAll()
  watch(range, loadAll)
  watch([granularity, keyId], () => {
    if (!on()) return
    void loadChart()
    void loadLatTrend()
  })
  onBeforeUnmount(() => panels().forEach((p) => p.controller?.abort()))

  function setRange(r: DashRange): void {
    if (!hourlyAllowed(r)) granularity.value = 'day'
    range.value = r
  }
  /** A rolling window moves to now; a fixed one is read again (nothing kept from before). */
  function refresh(): void {
    trendCache.clear()
    latCache.clear()
    if (range.value.rolling) range.value = rollingRange()
    else loadAll()
  }

  const totals = computed<PanelView<DrillTotals>>(() => {
    const d = models.data ? sumModels(models.data) : null
    const minutes = (range.value.end.getTime() - range.value.start.getTime()) / 60_000
    return { loading: models.loading, error: models.error, data: d ? { ...d, rpm: d.requests / minutes, tpm: d.total / minutes } : null }
  })
  const rows = computed<PanelView<TrendRow[]>>(() => ({
    loading: chart.loading,
    error: chart.error,
    data: chart.data ? trendRows(bucketKeys(range.value, granularity.value), windowTrend(chart.data, range.value), latTrend.data?.buckets ?? []) : null
  }))

  return { range, granularity, busy, summary, latTrend, models, totals, rows, setRange, refresh, windowQuery, loadChart, loadSummary, loadLatTrend, loadModels }
}

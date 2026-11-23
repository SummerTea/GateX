import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import type { PlatformModelStat, PlatformTrendPoint } from '@/api/adminDashboard'
import { getLatencySummary, getLatencyTrend, type LatencySummary, type LatencyTrend } from '@/api/dashboardAdmin'
import { loaded, type Loaded } from '@/views/platform/ops/loaded'
import { sumTrend, trendRows, type TokenTotals, type TrendRow } from './dashboardMetrics'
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
 * The overview sums an hourly read of the scope (a daily one for a window over 7 days: the days are whole); the trends
 * follow the chosen granularity and, for a user, the chosen API key. When the two reads would be the same one it is
 * made once. The key narrows the trends only: the overview is the user's.
 */
export function useDrill(o: { scope: () => DrillScope; keyId?: () => number; models?: boolean; enabled?: () => boolean; extraQuery?: () => Record<string, string> }) {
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

  const base = reactive(loaded<PlatformTrendPoint[]>())
  const chart = reactive(loaded<PlatformTrendPoint[]>())
  const summary = reactive(loaded<LatencySummary>())
  const latTrend = reactive(loaded<LatencyTrend>())
  const models = reactive(loaded<PlatformModelStat[]>())
  const panels = (): Array<Loaded<unknown>> => [base, chart, summary, latTrend, models]
  const busy = computed(() => panels().some((p) => p.loading))
  const failed = (): string => t('house.list.loadFailed')

  const baseGranularity = (): Granularity => (hourlyAllowed(range.value) ? 'hour' : 'day')
  const shared = (): boolean => !keyId() && granularity.value === baseGranularity()
  const keyScope = () => (keyId() ? { api_key_id: keyId() } : {})

  const loadBase = () => runPanel(base, (s) => readTrend(range.value, o.scope(), baseGranularity(), s), failed())
  const loadChart = () => (shared() ? idlePanel(chart) : runPanel(chart, (s) => readTrend(range.value, { ...o.scope(), ...keyScope() }, granularity.value, s), failed()))
  const loadSummary = () => runPanel(summary, (s) => getLatencySummary({ ...gatexWindow(range.value), ...o.scope() }, s), failed())
  const loadLatTrend = () => runPanel(latTrend, (s) => getLatencyTrend({ ...gatexWindow(range.value), ...o.scope(), ...keyScope(), granularity: granularity.value }, s), failed())
  const loadModels = () => (o.models ? runPanel(models, (s) => readModels(range.value, { user_id: o.scope().user_id }, s), failed()) : idlePanel(models))
  const retryTrends = (): void => {
    void loadBase()
    void loadChart()
  }
  /** A page asked about something it does not have (no model in its address) reads nothing. */
  const on = (): boolean => o.enabled?.() ?? true
  function loadAll(): void {
    if (!on()) {
      panels().forEach(idlePanel)
      return
    }
    void loadBase()
    void loadChart()
    void loadSummary()
    void loadLatTrend()
    void loadModels()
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
  /** A rolling window moves to now; a fixed one is read again. */
  function refresh(): void {
    if (range.value.rolling) range.value = rollingRange()
    else loadAll()
  }

  /** Minutes the overview's sums cover: from the first hour (or day) read to the end of the window. */
  const coveredMinutes = (): number => {
    const r = range.value
    if (baseGranularity() === 'hour') return (r.end.getTime() - Math.floor(r.start.getTime() / 3_600_000) * 3_600_000) / 60_000
    return bucketKeys(r, 'day').length * 1440
  }
  const totals = computed<PanelView<DrillTotals>>(() => {
    const d = base.data ? sumTrend(windowTrend(base.data, range.value)) : null
    const minutes = coveredMinutes()
    return { loading: base.loading, error: base.error, data: d ? { ...d, rpm: d.requests / minutes, tpm: d.total / minutes } : null }
  })
  const source = computed(() => (shared() ? base : chart))
  const rows = computed<PanelView<TrendRow[]>>(() => ({
    loading: source.value.loading,
    error: source.value.error,
    data: source.value.data ? trendRows(bucketKeys(range.value, granularity.value), windowTrend(source.value.data, range.value), latTrend.data?.buckets ?? []) : null
  }))

  return { range, granularity, busy, summary, latTrend, models, totals, rows, setRange, refresh, windowQuery, retryTrends, loadSummary, loadLatTrend, loadModels }
}

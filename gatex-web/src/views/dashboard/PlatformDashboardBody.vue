<template>
  <Page>
    <DashboardTabs />

    <SystemMetrics :state="stats" :active="active" @retry="loadStats" @retry-active="loadActive" />

    <!-- Right now, whatever the window: what usage_logs cannot show until the requests end. -->
    <LiveInflight :state="live.state" :model="model" :breakdown="!model" @retry="live.read" />

    <!-- Above this line is "now"; everything below follows the window. The filters stay at the top of the content while it scrolls
         (above the cards and their chart tooltips, below drawers and popovers); the line under them is the divide. -->
    <div class="sticky top-0 z-20 -mx-5 border-b border-border bg-surface px-5 py-2" data-test="dash-filter-dock">
      <DashFilterBar :range="range" :granularity="granularity" :busy="busy" @update:range="onRange" @update:granularity="(g) => (granularity = g)" @refresh="refresh" />
    </div>

    <RangeMetrics :tokens="totals" :latency="summary" :previous="previous" @retry-tokens="loadModels" @retry-latency="loadSummary" />

    <!-- The errors of the window come first under its figures; the usage charts stand between them and the ops charts (the slot). -->
    <OpsPanels :range="range" :refresh-token="opsToken" :granularity="granularity" :model="model">
      <div class="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <ModelDistribution class="xl:col-span-4" :state="models" :selected="model" :options="modelNames" @update:selected="(m) => (model = m)" @retry="loadModels" @open="openModel" />
        <TokenTrend class="xl:col-span-8" :state="trendView" :title="t('dash.trend.tokens')" test-id="dash-token-trend" @retry="loadTrend" />
      </div>
      <!-- The two charts that carry the first-token time, side by side to be read against each other. -->
      <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <TtftPrefillTrend :state="latView" @retry="loadLatTrend" />
        <TokenTtftTrend :state="trendView" :latency-error="latTrend.error" @retry="loadTrend" @retry-latency="loadLatTrend" />
      </div>
    </OpsPanels>

    <UserRanking :state="ranking" :sort="sort" :unresolved="unresolved" :page="rankPage" :page-size="RANK_PAGE" :total="rankTotal" @update:sort="(s) => (sort = s)" @update:page="(p) => ((rankPage = p), loadRanking())" @retry="loadRanking" @open="openUser" />

    <SouthSection :range="range" :granularity="granularity" :refresh-token="opsToken" :models="models.data" :models-loading="models.loading" :preferred="model" :live="live.state.data" />
  </Page>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { getPlatformStats, type PlatformModelStat, type PlatformStats, type PlatformTrendPoint } from '@/api/adminDashboard'
import type { ResolvedNativeUser } from '@/api/admin'
import { getActiveMembers, getLatencySummary, getLatencyTrend, getUsersRanking, type ActiveMembers, type LatencySummary, type LatencyTrend, type RankBy } from '@/api/dashboardAdmin'
import { Page } from '@/components/house'
import { createNativeResolver } from '@/composables/nativeUsers'
import { loaded, type Loaded } from '@/views/platform/ops/loaded'
import { sumModels, trendRows, type RankedRow, type TokenTotals, type TrendRow } from './dashboardMetrics'
import { bucketKeys, drillRangeQuery, fitGranularity, gatexWindow, granularityFromQuery, previousWindow, rangeFromQuery, rangeQuery, refreshedRange, windowTrend, type DashRange, type Granularity, type PreviousWindow } from './dashboardRange'
import { readModels, readTrend } from './dashboardSources'
import DashboardTabs from './DashboardTabs.vue'
import { runPanel, type PanelView } from './panel'
import { useLiveDashboard } from './useLiveDashboard'
import DashFilterBar from './parts/DashFilterBar.vue'
import LiveInflight from './parts/LiveInflight.vue'
import ModelDistribution from './parts/ModelDistribution.vue'
import OpsPanels from './parts/OpsPanels.vue'
import SouthSection from './parts/SouthSection.vue'
import RangeMetrics from './parts/RangeMetrics.vue'
import SystemMetrics from './parts/SystemMetrics.vue'
import TokenTrend from './parts/TokenTrend.vue'
import TokenTtftTrend from './parts/TokenTtftTrend.vue'
import TtftPrefillTrend from './parts/TtftPrefillTrend.vue'
import UserRanking from './parts/UserRanking.vue'

/**
 * 仪表盘 · 全平台 (platform administrator), after AIStack's admin dashboard. The window (to the minute, in the
 * SERVER's zone), the granularity, the model and the ranking order live in the address. Every block reads and fails
 * on its own. The figures of the window are the sum of the model split (GateX reads it to the minute); the trend is
 * upstream's whole days, cut to the window's hours (dashboardRange.ts).
 */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const first = (v: unknown): string => String(Array.isArray(v) ? v[0] : (v ?? '')).trim()
const range = ref<DashRange>(rangeFromQuery(route.query))
// The address's granularity where the window allows it; else the window's default (`defaultGranularity`).
const granularity = ref<Granularity>(granularityFromQuery(route.query.granularity, range.value))
const model = ref(first(route.query.model))
// `sort_by` as AIStack names it; the old `sort` is still read.
const wantedSort = first(route.query.sort_by) || first(route.query.sort)
const sort = ref<RankBy>(wantedSort === 'tokens' || wantedSort === 'cost' || wantedSort === 'ttft' ? wantedSort : 'requests')

watch(
  [range, granularity, model, sort],
  () => void router.replace({ query: { ...rangeQuery(range.value), granularity: granularity.value, ...(model.value ? { model: model.value } : {}), ...(sort.value === 'requests' ? {} : { sort_by: sort.value }) } }),
  { immediate: true }
)

/** The requests in flight now (every few seconds; of the page's model, else of every model). */
const live = useLiveDashboard(() => model.value)
const stats = reactive(loaded<PlatformStats>())
const active = reactive(loaded<ActiveMembers>())
const trend = reactive(loaded<PlatformTrendPoint[]>())
const summary = reactive(loaded<LatencySummary>())
const latTrend = reactive(loaded<LatencyTrend>())
const models = reactive(loaded<PlatformModelStat[]>())
const ranking = reactive(loaded<RankedRow[]>())
const unresolved = ref(false)
/** Bumped to make the ops panels (which read on their own) read again with a fixed window. */
const opsToken = ref(0)
const resolver = createNativeResolver()
const panels = (): Array<Loaded<unknown>> => [stats, active, trend, summary, latTrend, models, ranking]
const busy = computed(() => panels().some((p) => p.loading))
const failed = (): string => t('house.list.loadFailed')

/** Trend answers kept until a refresh: a switch from hours to days and back asks nothing. */
const trendCache = new Map<string, PlatformTrendPoint[]>()
const latCache = new Map<string, LatencyTrend>()
const memoKey = (): string => `${range.value.start.getTime()}~${range.value.end.getTime()}|${model.value}|${granularity.value}`

/**
 * The window the cards are compared with, read with the very same reads (the model split, the latency summary). Those two answers
 * are kept by window until a refresh (which keeps only the comparison window, lying in the past): going one period back (‹) then
 * finds the window it moves to already read as the comparison. The trends are kept the same way, by window and granularity.
 * A comparison fails on its own and shows no hint, never an error card.
 */
const prevModels = reactive(loaded<PlatformModelStat[]>())
const prevSummary = reactive(loaded<LatencySummary>())
const modelsCache = new Map<string, PlatformModelStat[]>()
const summaryCache = new Map<string, LatencySummary>()
const windowKey = (w: Pick<DashRange, 'start' | 'end'>): string => `${w.start.getTime()}~${w.end.getTime()}`
const prevWindow = computed(() => previousWindow(range.value))

const scope = () => (model.value ? { model: model.value } : {})
const loadStats = () => runPanel(stats, (s) => getPlatformStats(s), failed())
/** Yesterday and this month's active members: "now" like the cards (the window does not move them). */
const loadActive = () => runPanel(active, (s) => getActiveMembers(s), failed())
const loadTrend = () => runPanel(trend, (s) => readTrend(range.value, scope(), granularity.value, s), failed(), { cache: trendCache, key: memoKey() })
const readSummary = (w: Pick<DashRange, 'start' | 'end'>, s: AbortSignal): Promise<LatencySummary> => getLatencySummary({ ...gatexWindow(w), ...scope() }, s)
const summaryKey = (w: Pick<DashRange, 'start' | 'end'>): string => `${windowKey(w)}|${model.value}`
const loadSummary = () => runPanel(summary, (s) => readSummary(range.value, s), failed(), { cache: summaryCache, key: summaryKey(range.value) })
const loadPrevSummary = () => runPanel(prevSummary, (s) => readSummary(prevWindow.value, s), failed(), { cache: summaryCache, key: summaryKey(prevWindow.value) })
const loadLatTrend = () => runPanel(latTrend, (s) => getLatencyTrend({ ...gatexWindow(range.value), ...scope(), granularity: granularity.value }, s), failed(), { cache: latCache, key: memoKey() })
/** The split of every model: the window's figures, the distribution and the candidates of the model filter. */
const loadModels = () => runPanel(models, (s) => readModels(range.value, {}, s), failed(), { cache: modelsCache, key: windowKey(range.value) })
const loadPrevModels = () => runPanel(prevModels, (s) => readModels(prevWindow.value, {}, s), failed(), { cache: modelsCache, key: windowKey(prevWindow.value) })
/** 用户用量 pages through every user of the window, RANK_PAGE at a time; a new window, model or order starts at page 1. */
const RANK_PAGE = 10
const rankPage = ref(1)
const rankTotal = ref(0)
const loadRanking = () =>
  runPanel(
    ranking,
    async (s) => {
      const res = await getUsersRanking({ ...gatexWindow(range.value), ...scope(), sort_by: sort.value, limit: RANK_PAGE, offset: (rankPage.value - 1) * RANK_PAGE }, s)
      rankTotal.value = res.total_users ?? res.ranking.length
      let people = new Map<number, ResolvedNativeUser | null>()
      unresolved.value = false
      try {
        people = await resolver.resolve(res.ranking.map((r) => r.user_id), s)
      } catch (e) {
        if (s.aborted) throw e
        unresolved.value = res.ranking.length > 0
      }
      return res.ranking.map((r) => ({ ...r, who: people.get(r.user_id) ?? null }))
    },
    failed()
  )
/** Everything that follows the window (the cards of the system are "now" and do not). */
function loadWindow(): void {
  rankPage.value = 1
  void loadTrend()
  void loadSummary()
  void loadLatTrend()
  void loadModels()
  void loadRanking()
  void loadPrevModels()
  void loadPrevSummary()
}

void loadStats()
void loadActive()
loadWindow()
watch([range, granularity, model], ([r, g, m], [pr, pg, pm]) => {
  if (r !== pr) return loadWindow()
  if (g !== pg || m !== pm) {
    void loadTrend()
    void loadLatTrend()
  }
  // The model narrows the summary and the ranking too; the model split is of every model.
  if (m !== pm) {
    void loadSummary()
    rankPage.value = 1
    void loadRanking()
    void loadPrevSummary()
  }
})
watch(sort, () => {
  rankPage.value = 1
  void loadRanking()
})
onBeforeUnmount(() => [...panels(), prevModels, prevSummary].forEach((p) => (p as Loaded<unknown>).controller?.abort()))

/** A window the granularity cannot be read for (minutes past 24 hours, hours past 7 days) takes the window's default. */
function onRange(r: DashRange): void {
  granularity.value = fitGranularity(granularity.value, r)
  range.value = r
}
/** Empties a cache but keeps one answer: the comparison window, which lies in the past and cannot have changed. */
function clearExcept<T>(cache: Map<string, T>, keep: string): void {
  const kept = cache.get(keep)
  cache.clear()
  if (kept !== undefined && prevWindow.value.end.getTime() <= Date.now()) cache.set(keep, kept)
}
/** A rolling window or a quick range moves with the clock (which re-reads every block); a fixed one re-reads. 系统指标 is read either way. */
function refresh(): void {
  trendCache.clear()
  latCache.clear()
  clearExcept(modelsCache, windowKey(prevWindow.value))
  clearExcept(summaryCache, summaryKey(prevWindow.value))
  void loadStats()
  void loadActive()
  const next = refreshedRange(range.value)
  // (through the path of any change of window: a window that grew past 7 days is read by day)
  if (next !== range.value) onRange(next)
  else {
    loadWindow()
    opsToken.value++
  }
}

/** The figures of the window: the sum of the model split (a chosen model: its row). */
const totals = computed<PanelView<TokenTotals>>(() => ({ loading: models.loading, error: models.error, data: models.data ? sumModels(models.data, model.value) : null }))
const rowsOf = computed<TrendRow[] | null>(() => (trend.data ? trendRows(bucketKeys(range.value, granularity.value), windowTrend(trend.data, range.value), latTrend.data?.buckets ?? [], granularity.value) : null))
const trendView = computed<PanelView<TrendRow[]>>(() => ({ loading: trend.loading, error: trend.error, data: rowsOf.value }))
/** The first-token chart's rows: GateX's latency trend alone on the window's grid (upstream's tokens play no part). */
const latView = computed<PanelView<TrendRow[]>>(() => ({
  loading: latTrend.loading,
  error: latTrend.error,
  data: latTrend.data ? trendRows(bucketKeys(range.value, granularity.value), [], latTrend.data.buckets, granularity.value) : null
}))
/** The comparison of the range cards: what the previous window read, and how to name it. Failed or still reading: no hint. */
const previous = computed<{ tokens: TokenTotals | null; latency: LatencySummary | null; label: PreviousWindow['label'] }>(() => ({
  tokens: prevModels.data ? sumModels(prevModels.data, model.value) : null,
  latency: prevSummary.data,
  label: prevWindow.value.label
}))
const modelNames = computed(() => (models.data ?? []).map((m) => m.model))

/** A drill-down is asked for the window the page is on: the rolling one stays rolling (`range=24h`), a fixed one is named. */
const drillQuery = () => ({ ...drillRangeQuery(range.value), granularity: granularity.value })
const openModel = (m: string): void => void router.push({ path: '/platform/dashboard/models', query: { ...drillQuery(), model: m } })
const openUser = (id: number): void => void router.push({ path: `/platform/dashboard/users/${id}`, query: drillQuery() })
</script>

<template>
  <Page>
    <DashboardTabs />

    <SystemMetrics :state="stats" @retry="loadStats" />

    <DashFilterBar :range="range" :granularity="granularity" :busy="busy" @update:range="onRange" @update:granularity="(g) => (granularity = g)" @refresh="refresh" />

    <RangeMetrics :tokens="totals" :latency="summary" @retry-tokens="retryTokens" @retry-latency="loadSummary" />

    <div class="grid grid-cols-1 gap-4 xl:grid-cols-4">
      <ModelDistribution class="xl:col-span-2" :state="models" :selected="model" :options="modelNames" @update:selected="(m) => (model = m)" @retry="loadModels" @open="openModel" />
      <TokenTtftTrend class="xl:col-span-2" :state="trendView" :latency-error="latTrend.error" @retry="loadTrend" @retry-latency="loadLatTrend" />
      <TokenTrend class="xl:col-span-4" :state="trendView" :title="t('dash.trend.tokens')" test-id="dash-token-trend" @retry="loadTrend" />
    </div>

    <UserRanking :state="ranking" :sort="sort" :unresolved="unresolved" @update:sort="(s) => (sort = s)" @retry="loadRanking" @open="openUser" />
  </Page>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { getPlatformModels, getPlatformStats, getPlatformTrend, type PlatformModelStat, type PlatformStats, type PlatformTrendPoint } from '@/api/adminDashboard'
import type { ResolvedNativeUser } from '@/api/admin'
import { getLatencySummary, getLatencyTrend, getUsersRanking, type LatencySummary, type LatencyTrend, type RankBy } from '@/api/dashboardAdmin'
import { Page } from '@/components/house'
import { createNativeResolver } from '@/composables/nativeUsers'
import { loaded, type Loaded } from '@/views/platform/ops/loaded'
import { sumTrend, trendRows, type RankedRow, type TokenTotals, type TrendRow } from './dashboardMetrics'
import { bucketKeys, gatexWindow, hourlyAllowed, localInput, rangeFromQuery, rangeQuery, rollingRange, upstreamDays, windowTrend, type DashRange, type Granularity } from './dashboardRange'
import DashboardTabs from './DashboardTabs.vue'
import { idlePanel, runPanel, type PanelView } from './panel'
import DashFilterBar from './parts/DashFilterBar.vue'
import ModelDistribution from './parts/ModelDistribution.vue'
import RangeMetrics from './parts/RangeMetrics.vue'
import SystemMetrics from './parts/SystemMetrics.vue'
import TokenTrend from './parts/TokenTrend.vue'
import TokenTtftTrend from './parts/TokenTtftTrend.vue'
import UserRanking from './parts/UserRanking.vue'

/**
 * 仪表盘 · 全平台 (platform administrator), after AIStack's admin dashboard. The window (to the minute), the
 * granularity, the model and the ranking order live in the address. Every block reads and fails on its own; the
 * window is converted for each backend in dashboardRange.ts (GateX's reads take it as it is, upstream's take whole days).
 */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const first = (v: unknown): string => String(Array.isArray(v) ? v[0] : (v ?? '')).trim()
const range = ref<DashRange>(rangeFromQuery(route.query))
const granularity = ref<Granularity>(first(route.query.granularity) !== 'day' && hourlyAllowed(range.value) ? 'hour' : 'day')
const model = ref(first(route.query.model))
const sort = ref<RankBy>(['tokens', 'cost'].includes(first(route.query.sort)) ? (first(route.query.sort) as RankBy) : 'requests')

watch(
  [range, granularity, model, sort],
  () => void router.replace({ query: { ...rangeQuery(range.value), granularity: granularity.value, ...(model.value ? { model: model.value } : {}), ...(sort.value === 'requests' ? {} : { sort: sort.value }) } }),
  { immediate: true }
)

const stats = reactive(loaded<PlatformStats>())
const trend = reactive(loaded<PlatformTrendPoint[]>())
/** The hourly trend a daily view sums its window from (a window of at most 7 days): upstream's days are whole, its hours are not. */
const hourTrend = reactive(loaded<PlatformTrendPoint[]>())
const summary = reactive(loaded<LatencySummary>())
const latTrend = reactive(loaded<LatencyTrend>())
const models = reactive(loaded<PlatformModelStat[]>())
const ranking = reactive(loaded<RankedRow[]>())
const unresolved = ref(false)
const resolver = createNativeResolver()
const panels = (): Array<Loaded<unknown>> => [stats, trend, hourTrend, summary, latTrend, models, ranking]
const busy = computed(() => panels().some((p) => p.loading))
const failed = (): string => t('house.list.loadFailed')

const scope = () => (model.value ? { model: model.value } : {})
const needsHourTotals = (): boolean => granularity.value === 'day' && hourlyAllowed(range.value)
const loadStats = () => runPanel(stats, (s) => getPlatformStats(s), failed())
const loadTrend = () => runPanel(trend, (s) => getPlatformTrend({ ...upstreamDays(range.value), ...scope(), granularity: granularity.value }, s), failed())
const loadHourTotals = () => (needsHourTotals() ? runPanel(hourTrend, (s) => getPlatformTrend({ ...upstreamDays(range.value), ...scope(), granularity: 'hour' }, s), failed()) : idlePanel(hourTrend))
const loadSummary = () => runPanel(summary, (s) => getLatencySummary({ ...gatexWindow(range.value), ...scope() }, s), failed())
const loadLatTrend = () => runPanel(latTrend, (s) => getLatencyTrend({ ...gatexWindow(range.value), ...scope(), granularity: granularity.value }, s), failed())
const loadModels = () => runPanel(models, (s) => getPlatformModels(upstreamDays(range.value), s), failed())
const loadRanking = () =>
  runPanel(
    ranking,
    async (s) => {
      const res = await getUsersRanking({ ...gatexWindow(range.value), sort_by: sort.value, limit: 10 }, s)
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
const retryTokens = (): void => {
  void loadTrend()
  void loadHourTotals()
}
/** Everything that follows the window (the cards of the system are "now" and do not). */
function loadWindow(): void {
  void loadTrend()
  void loadHourTotals()
  void loadSummary()
  void loadLatTrend()
  void loadModels()
  void loadRanking()
}

void loadStats()
loadWindow()
watch([range, granularity, model], ([r, g, m], [pr, pg, pm]) => {
  if (r !== pr) return loadWindow()
  if (g !== pg || m !== pm) {
    void loadTrend()
    void loadHourTotals()
    void loadLatTrend()
  }
  // The model narrows the latency summary too; the model split and the ranking do not read it.
  if (m !== pm) void loadSummary()
})
watch(sort, () => void loadRanking())
onBeforeUnmount(() => panels().forEach((p) => p.controller?.abort()))

function onRange(r: DashRange): void {
  if (!hourlyAllowed(r)) granularity.value = 'day'
  range.value = r
}
/** A rolling window moves to now (which re-reads every block); a fixed one re-reads. 系统指标 is read either way. */
function refresh(): void {
  void loadStats()
  if (range.value.rolling) range.value = rollingRange()
  else loadWindow()
}

/** The tokens of the window: from the hourly trend (cut to the window), or whole days when a window is too long for hours. */
const totals = computed<PanelView<TokenTotals>>(() => {
  const src = granularity.value === 'hour' || !hourlyAllowed(range.value) ? trend : hourTrend
  return { loading: src.loading, error: src.error, data: src.data ? sumTrend(windowTrend(src.data, range.value)) : null }
})
const rowsOf = computed<TrendRow[] | null>(() => (trend.data ? trendRows(bucketKeys(range.value, granularity.value), windowTrend(trend.data, range.value), latTrend.data?.buckets ?? []) : null))
const trendView = computed<PanelView<TrendRow[]>>(() => ({ loading: trend.loading, error: trend.error, data: rowsOf.value }))
const modelNames = computed(() => (models.data ?? []).map((m) => m.model))

const drillQuery = () => ({ start: localInput(range.value.start), end: localInput(range.value.end), granularity: granularity.value })
const openModel = (m: string): void => void router.push({ path: '/platform/dashboard/models', query: { ...drillQuery(), model: m } })
const openUser = (id: number): void => void router.push({ path: `/platform/dashboard/users/${id}`, query: drillQuery() })
</script>

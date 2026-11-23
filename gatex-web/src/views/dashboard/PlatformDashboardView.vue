<template>
  <Page>
    <DashboardTabs />

    <section v-if="stats.error.value" class="rounded-lg border border-border bg-surface" data-test="pd-stats-error">
      <TableEmpty :error="stats.error.value" @retry="stats.reload" />
    </section>
    <section v-else class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="pd-stats">
      <template v-if="!stats.data.value">
        <div v-for="i in 8" :key="i" class="flex h-[74px] items-center gap-3 rounded-lg border border-border bg-surface p-4 shadow-card"><GxSkeleton height="20px" width="60%" /></div>
      </template>
      <template v-else>
        <GxStatCard v-for="c in cards" :key="c.key" :title="c.title" :value="c.value" :icon="icon(c.icon)" :icon-variant="c.variant" :data-test="`pd-card-${c.key}`" />
      </template>
    </section>
    <p v-if="stats.data.value?.stats_stale" class="-mt-2 text-caption text-fg-muted" data-test="pd-stale">{{ t('platformDashboard.stale', { at: formatDateTime(stats.data.value.stats_updated_at) }) }}</p>

    <div class="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-4" data-test="pd-controls">
      <div class="flex flex-col gap-1">
        <span class="text-caption text-fg-muted">{{ t('team.usage.range') }}</span>
        <GxDateRangePicker :start-date="range.from" :end-date="range.to" @change="onRange" />
      </div>
      <Segmented v-model="granularity" :options="granularityOptions" :label="t('team.dashboard.granularity')" data-test="pd-granularity" />
    </div>

    <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="pd-trend">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-body font-medium text-fg">{{ t('team.dashboard.trend') }}</h3>
          <Segmented v-model="metric" :options="metricOptions" :label="t('team.dashboard.metric')" data-test="pd-metric" />
        </div>
        <GxSkeleton v-if="trend.loading" height="180px" />
        <PanelError v-else-if="trend.error" :message="trend.error" data-test="pd-trend-error" @retry="loadTrend" />
        <LineChart v-else :points="trendPoints" area :aria-label="t('team.dashboard.trend')" :format-value="metricFormat" />
      </section>

      <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="pd-models">
        <h3 class="mb-3 text-body font-medium text-fg">{{ t('team.dashboard.models') }}</h3>
        <GxSkeleton v-if="models.loading" height="180px" />
        <PanelError v-else-if="models.error" :message="models.error" data-test="pd-models-error" @retry="loadModels" />
        <DonutChart v-else :slices="modelSlices" :aria-label="t('team.dashboard.models')" :format-value="money4" />
      </section>
    </div>

    <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <section class="min-w-0 overflow-hidden rounded-lg border border-border bg-surface" data-test="pd-groups">
        <h3 class="border-b border-border px-4 py-3 text-body font-medium text-fg">{{ t('platformDashboard.groups') }}</h3>
        <PanelError v-if="groups.error" class="m-4" :message="groups.error" data-test="pd-groups-error" @retry="loadGroups" />
        <GxDataTable v-else :columns="groupColumns" :data="groups.data ?? []" :loading="groups.loading" row-key="group_id">
          <template #cell-group_name="{ row }"><span class="font-medium text-fg">{{ row.group_name || `#${row.group_id}` }}</span></template>
          <template #cell-requests="{ row }"><span class="tabular-nums">{{ formatNumber(row.requests) }}</span></template>
          <template #cell-total_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.total_tokens) }}</span></template>
          <template #cell-actual_cost="{ row }"><span class="tabular-nums">{{ money4(row.actual_cost) }}</span></template>
          <template #empty><TableEmpty :title="t('chart.noData')" /></template>
        </GxDataTable>
      </section>

      <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="pd-users">
        <!-- Upstream ranks upstream rows (one per team membership); each is shown as the person and team behind it. -->
        <h3 class="mb-3 text-body font-medium text-fg">{{ t('platformDashboard.topUsers') }}</h3>
        <GxSkeleton v-if="users.loading" height="140px" />
        <PanelError v-else-if="users.error" :message="users.error" data-test="pd-users-error" @retry="loadUsers" />
        <template v-else>
          <p v-if="usersUnresolved" class="mb-2 text-caption text-fg-muted" data-test="pd-users-unresolved">{{ t('platform.users.resolveFailed') }}</p>
          <BarChart :items="userBars" :aria-label="t('platformDashboard.topUsers')" :format-value="money4" />
          <ol v-if="(users.data ?? []).length > 0" class="mt-3 divide-y divide-border text-body" data-test="pd-users-list">
            <li v-for="(u, i) in users.data ?? []" :key="u.user_id" class="flex items-center justify-between gap-3 py-1.5">
              <span class="flex min-w-0 items-center gap-2 text-fg">
                <span class="tabular-nums text-fg-muted">{{ i + 1 }}</span>
                <template v-if="u.who">
                  <span class="truncate" data-test="pd-user-name">{{ resolvedName(u.who) }}</span>
                  <code class="font-mono text-caption text-fg-muted">{{ u.who.team.code }}</code>
                </template>
                <template v-else>
                  <span class="truncate" data-test="pd-user-upstream">{{ u.email || `#${u.user_id}` }}</span>
                  <GxTag tone="neutral">{{ t('usage.upstreamUser') }}</GxTag>
                </template>
              </span>
              <span class="shrink-0 tabular-nums text-fg-muted">{{ money4(u.actual_cost) }} · {{ formatNumber(u.requests) }}</span>
            </li>
          </ol>
        </template>
      </section>
    </div>
  </Page>
</template>

<script setup lang="ts">
import { computed, h, onBeforeUnmount, reactive, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import {
  getPlatformGroups,
  getPlatformModels,
  getPlatformStats,
  getPlatformTrend,
  getPlatformUserRanking,
  type PlatformGroupStat,
  type PlatformModelStat,
  type PlatformTrendPoint,
  type PlatformUserRank
} from '@/api/adminDashboard'
import type { ResolvedNativeUser } from '@/api/admin'
import { errorMessage } from '@/api/errors'
import { GxDataTable, GxDateRangePicker, GxSkeleton, GxStatCard, GxTag, type Column } from '@/components/base'
import { createNativeResolver, resolvedName } from '@/composables/nativeUsers'
import { BarChart, DonutChart, LineChart } from '@/components/charts'
import { formatCompact, formatDate, formatDateTime, formatMoney, formatNumber, Page, Segmented, TableEmpty } from '@/components/house'
import { GxIcon, type GxIconName } from '@/components/icons'
import { useAsyncResource } from '@/composables/useAsyncResource'
import { durationLabel } from '@/views/usage/usageLabels'
import DashboardTabs from './DashboardTabs.vue'
import PanelError from './PanelError.vue'

/**
 * 仪表盘 · 全平台 (platform administrator): upstream's admin dashboard endpoints. The cards are "now" and
 * "today" as the server counts them; trend, model and group split and the user ranking follow the chosen
 * range. Each panel loads and fails on its own.
 */
const { t } = useI18n()

/* ---- cards ---- */
const stats = useAsyncResource((signal) => getPlatformStats(signal))
type Variant = 'brand' | 'success' | 'warning' | 'danger'
const cards = computed<Array<{ key: string; title: string; value: string; icon: GxIconName; variant: Variant }>>(() => {
  const s = stats.data.value
  if (!s) return []
  const troubled = s.error_accounts + s.ratelimit_accounts + s.overload_accounts
  return [
    { key: 'keys', title: t('platformDashboard.card.keys'), value: `${formatNumber(s.active_api_keys)} / ${formatNumber(s.total_api_keys)}`, icon: 'key', variant: 'brand' },
    { key: 'accounts', title: t('platformDashboard.card.accounts'), value: [s.normal_accounts, s.error_accounts, s.ratelimit_accounts, s.overload_accounts].map((x) => formatNumber(x)).join(' / '), icon: troubled > 0 ? 'warning' : 'link', variant: troubled > 0 ? 'danger' : 'success' },
    { key: 'activeUsers', title: t('platformDashboard.card.activeUsers'), value: `${formatNumber(s.active_users)} / ${formatNumber(s.total_users)}`, icon: 'users', variant: 'brand' },
    { key: 'requests', title: t('platformDashboard.card.requests'), value: `${formatCompact(s.today_requests)} / ${formatCompact(s.total_requests)}`, icon: 'chartBar', variant: 'brand' },
    { key: 'tokens', title: t('platformDashboard.card.tokens'), value: `${formatCompact(s.today_tokens)} / ${formatCompact(s.total_tokens)}`, icon: 'grid', variant: 'success' },
    { key: 'cost', title: t('platformDashboard.card.cost'), value: `${formatMoney(s.today_actual_cost, 4)} / ${formatMoney(s.total_actual_cost, 4)}`, icon: 'inbox', variant: 'warning' },
    { key: 'rate', title: t('platformDashboard.card.rate'), value: `${formatCompact(s.rpm)} / ${formatCompact(s.tpm)}`, icon: 'arrowUp', variant: 'brand' },
    { key: 'duration', title: t('usage.stat.duration'), value: durationLabel(s.average_duration_ms), icon: 'clock', variant: 'brand' }
  ]
})

/* ---- range and granularity ---- */
const DEFAULT_DAYS = 7
/** By hour only for short ranges: a longer one is hundreds of points nobody can read. */
const HOURLY_MAX_DAYS = 7
const dayMs = 86400000
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs) + 1
function lastDays(n: number): { from: string; to: string } {
  const end = new Date()
  return { from: formatDate(new Date(end.getFullYear(), end.getMonth(), end.getDate() - (n - 1))), to: formatDate(end) }
}
const range = ref(lastDays(DEFAULT_DAYS))
const granularity = ref<'day' | 'hour'>('day')
const hourlyAllowed = computed(() => daysBetween(range.value.from, range.value.to) <= HOURLY_MAX_DAYS)
const granularityOptions = computed<Array<{ value: 'day' | 'hour'; label: string; disabled?: boolean; reason?: string }>>(() => [
  { value: 'day', label: t('team.dashboard.byDay') },
  { value: 'hour', label: t('team.dashboard.byHour'), disabled: !hourlyAllowed.value, reason: t('team.dashboard.hourlyLimit', { max: HOURLY_MAX_DAYS }) }
])
function onRange(r: { startDate: string; endDate: string }): void {
  if (!hourlyAllowed.value || daysBetween(r.startDate, r.endDate) > HOURLY_MAX_DAYS) granularity.value = 'day'
  range.value = { from: r.startDate, to: r.endDate }
}

/* ---- the four range panels ---- */
interface Loaded<T> {
  loading: boolean
  error: string
  data: T | null
  controller: AbortController | null
}
const loaded = <T,>(): Loaded<T> => ({ loading: true, error: '', data: null, controller: null })
const trend = reactive(loaded<PlatformTrendPoint[]>())
const models = reactive(loaded<PlatformModelStat[]>())
const groups = reactive(loaded<PlatformGroupStat[]>())
/** A ranking row with the person and team behind its upstream user (null: GateX does not know that user). */
type RankedUser = PlatformUserRank & { who: ResolvedNativeUser | null }
const users = reactive(loaded<RankedUser[]>())
const resolver = createNativeResolver()
/** The ranking is shown, but who its upstream users are could not be read. */
const usersUnresolved = ref(false)

async function run<T>(state: Loaded<T>, fetch: (signal: AbortSignal) => Promise<T>): Promise<void> {
  state.controller?.abort()
  const mine = (state.controller = new AbortController())
  state.loading = true
  state.error = ''
  try {
    const data = await fetch(mine.signal)
    if (mine.signal.aborted) return
    ;(state as Loaded<unknown>).data = data
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    state.data = null
    state.error = errorMessage(e, t('house.list.loadFailed'))
  }
  if (!mine.signal.aborted) state.loading = false
}
const dates = () => ({ start_date: range.value.from, end_date: range.value.to })
const loadTrend = () => run(trend, (s) => getPlatformTrend({ ...dates(), granularity: granularity.value }, s))
const loadModels = () => run(models, (s) => getPlatformModels(dates(), s))
const loadGroups = () => run(groups, (s) => getPlatformGroups(dates(), s))
// The ranking, then ONE resolve request for its (at most ten) upstream user ids. When that fails the
// ranking is still shown, with the upstream addresses.
const loadUsers = () =>
  run(users, async (s): Promise<RankedUser[]> => {
    const rows = await getPlatformUserRanking({ ...dates(), limit: 10 }, s)
    let people = new Map<number, ResolvedNativeUser | null>()
    usersUnresolved.value = false
    try {
      people = await resolver.resolve(rows.map((r) => r.user_id), s)
    } catch (e) {
      if (s.aborted) throw e
      usersUnresolved.value = rows.length > 0
    }
    return rows.map((r) => ({ ...r, who: people.get(r.user_id) ?? null }))
  })
watch(
  range,
  () => {
    void loadTrend()
    void loadModels()
    void loadGroups()
    void loadUsers()
  },
  { immediate: true }
)
watch(granularity, () => void loadTrend())
onBeforeUnmount(() => [trend, models, groups, users].forEach((s) => s.controller?.abort()))

type Metric = 'total_tokens' | 'actual_cost' | 'requests'
const metric = ref<Metric>('total_tokens')
const metricOptions = computed<Array<{ value: Metric; label: string }>>(() => [
  { value: 'total_tokens', label: t('team.usage.tokens') },
  { value: 'actual_cost', label: t('team.usage.cost') },
  { value: 'requests', label: t('team.usage.requests') }
])
const money4 = (n: number): string => formatMoney(n, 4)
const metricFormat = computed(() => (metric.value === 'actual_cost' ? money4 : formatNumber))
/** `2026-11-20` -> `11-20`; `2026-11-20 14:00` -> `11-20 14:00`. */
const trendPoints = computed(() => (trend.data ?? []).map((p) => ({ label: p.date.slice(5), value: p[metric.value] })))

const MODEL_SLICES = 6
const modelSlices = computed(() => {
  const rows = [...(models.data ?? [])].sort((a, b) => b.actual_cost - a.actual_cost)
  const head = rows.slice(0, MODEL_SLICES).map((m) => ({ label: m.model, value: m.actual_cost }))
  const rest = rows.slice(MODEL_SLICES).reduce((s, m) => s + m.actual_cost, 0)
  return rest > 0 ? [...head, { label: t('team.dashboard.otherModels'), value: rest }] : head
})

const groupColumns = computed<Column[]>(() => [
  { key: 'group_name', label: t('usage.field.group') },
  { key: 'requests', label: t('team.usage.requests'), sortable: true },
  { key: 'total_tokens', label: t('team.usage.tokens'), sortable: true },
  { key: 'actual_cost', label: t('team.usage.cost'), sortable: true }
])
const userBars = computed(() => (users.data ?? []).filter((u) => u.actual_cost > 0).map((u) => ({ label: u.who ? resolvedName(u.who) : u.email || `#${u.user_id}`, value: u.actual_cost })))

const icon = (name: GxIconName) => (_p: unknown, { attrs }: { attrs: Record<string, unknown> }) => h(GxIcon, { name, ...attrs })
</script>

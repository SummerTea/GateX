<template>
  <Page>
    <DashboardTabs />

    <QueryFilter @search="list.search" @reset="onReset">
      <QueryField :label="t('team.members.team')">
        <template #default="{ id }">
          <TeamPicker :id="id" :model-value="teamId" :teams="scope.teams.value" :aria-label="t('team.members.team')" @update:model-value="onTeam" />
        </template>
      </QueryField>
      <QueryField :label="t('team.usage.range')">
        <template #default>
          <GxDateRangePicker :start-date="range.from" :end-date="range.to" @change="onRange" />
          <p v-if="rangeError" class="gx-form-error" data-test="range-error">{{ rangeError }}</p>
        </template>
      </QueryField>
      <QueryField label-hidden>
        <template #default="{ id }">
          <label class="gx-check-label h-ctl">
            <input :id="id" type="checkbox" :checked="list.filters.subtree" class="gx-checkbox" data-test="subtree" @change="list.apply({ subtree: ($event.target as HTMLInputElement).checked })" />
            {{ t('team.members.subtreeHint') }}
          </label>
        </template>
      </QueryField>
    </QueryFilter>

    <section v-if="list.error.value" class="rounded-lg border border-border bg-surface" data-test="usage-error">
      <TableEmpty :error="list.error.value" @retry="list.reload" />
    </section>
    <template v-else>
      <section class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="usage-stats">
        <template v-if="!result">
          <div v-for="i in 4" :key="i" class="flex h-[74px] items-center gap-3 rounded-lg border border-border bg-surface p-4"><GxSkeleton height="20px" width="60%" /></div>
        </template>
        <template v-else>
          <GxStatCard :title="t('team.usage.requests')" :value="formatNumber(result.requests)" :icon="icon('chartBar')" />
          <GxStatCard :title="t('team.usage.tokens')" :value="formatCompact(result.total_tokens)" :icon="icon('grid')" icon-variant="success" />
          <GxStatCard :title="t('team.usage.cost')" :value="formatMoney(result.total_cost, 4)" :icon="icon('clock')" icon-variant="warning" />
          <GxStatCard :title="t('team.usage.members')" :value="result.member_count" :icon="icon('users')" />
        </template>
      </section>

      <p v-if="zeroCostHint" class="text-caption text-fg-muted" data-test="zero-cost-hint">{{ t('team.usage.zeroCostHint') }}</p>

      <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="trend-panel">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 class="gx-card-title">{{ t('team.dashboard.trend') }}</h3>
            <div class="flex flex-wrap items-center gap-2">
              <Segmented v-model="metric" :options="metricOptions" :label="t('team.dashboard.metric')" data-test="trend-metric" />
              <Segmented v-model="granularity" :options="granularityOptions" :label="t('team.dashboard.granularity')" data-test="trend-granularity" />
            </div>
          </div>
          <GxSkeleton v-if="trend.loading" height="180px" />
          <GxAlert v-else-if="trend.error" type="error" data-test="trend-error">
            <span class="text-fg">{{ trend.error }}</span>
            <template #action><GxButton size="sm" @click="loadTrend">{{ t('house.list.retry') }}</GxButton></template>
          </GxAlert>
          <LineChart v-else :points="trendPoints" area :tone="METRIC_TONE[metric]" :aria-label="t('team.dashboard.trend')" :format-value="metricFormat" />
        </section>

        <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="models-panel">
          <h3 class="gx-card-title mb-4">{{ t('team.dashboard.models') }}</h3>
          <GxSkeleton v-if="models.loading" height="180px" />
          <GxAlert v-else-if="models.error" type="error" data-test="models-error">
            <span class="text-fg">{{ models.error }}</span>
            <template #action><GxButton size="sm" @click="loadModels">{{ t('house.list.retry') }}</GxButton></template>
          </GxAlert>
          <DonutChart v-else :slices="modelSlices" :aria-label="t('team.dashboard.models')" :format-value="modelFormat" />
        </section>
      </div>

      <section v-if="modelRows.length > 0" class="overflow-hidden rounded-lg border border-border bg-surface" data-test="models-table">
        <GxDataTable :columns="modelColumns" :data="modelRows" row-key="model">
          <template #cell-model="{ row }"><span class="font-medium text-fg">{{ row.model }}</span></template>
          <template #cell-requests="{ row }"><span class="tabular-nums">{{ formatNumber(row.requests) }}</span></template>
          <template #cell-total_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.total_tokens) }}</span></template>
          <template #cell-cost="{ row }"><span class="tabular-nums">{{ formatMoney(row.cost, 4) }}</span></template>
        </GxDataTable>
      </section>

      <section v-if="topMembers.length > 1" class="rounded-lg border border-border bg-surface p-4" data-test="top-members">
        <h3 class="gx-card-title mb-4">{{ topByCost ? t('team.dashboard.topCost') : t('team.dashboard.topRequests') }}</h3>
        <BarChart :items="topMembers" :tone="topByCost ? METRIC_TONE.cost : METRIC_TONE.requests" :aria-label="topByCost ? t('team.dashboard.topCost') : t('team.dashboard.topRequests')" :format-value="topByCost ? money4 : formatNumber" :format-tick="topByCost ? money4 : String" />
      </section>

      <section class="overflow-hidden rounded-lg border border-border bg-surface" :class="refreshing && 'opacity-60'" :aria-busy="list.loading.value" data-test="usage-members">
        <GxDataTable :columns="memberColumns" :data="memberRows" :loading="initialLoading" row-key="member_id">
          <template #cell-display_name="{ row }">
            <div class="flex items-center gap-2">
              <div class="min-w-0"><p class="truncate font-medium text-fg">{{ row.display_name || row.email }}</p><p v-if="row.display_name" class="truncate text-caption text-fg-muted">{{ row.email }}</p></div>
              <GxTag v-if="row.member_status !== 'active'" :tone="row.member_status === 'removed' ? 'danger' : 'warning'" data-test="member-status">{{ t(`team.memberStatus.${row.member_status}`) }}</GxTag>
            </div>
          </template>
          <template #cell-requests="{ row }"><span class="tabular-nums">{{ formatNumber(row.requests) }}</span></template>
          <template #cell-total_input_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.total_input_tokens) }}</span></template>
          <template #cell-cache_hit_rate="{ row }"><span class="tabular-nums">{{ formatHitRate(row.cache_hit_rate) || '-' }}</span></template>
          <template #cell-output_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.output_tokens) }}</span></template>
          <template #cell-total_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.total_tokens) }}</span></template>
          <template #cell-cost="{ row }"><span class="tabular-nums">{{ formatMoney(row.cost, 4) }}</span></template>
          <template #cell-ttft_p50="{ row }"><span class="tabular-nums" data-test="member-ttft50">{{ msText(row.ttft_p50) }}</span></template>
          <template #cell-ttft_p90="{ row }"><span class="tabular-nums" data-test="member-ttft90">{{ msText(row.ttft_p90) }}</span></template>
          <template #cell-tpot_p50="{ row }"><span class="tabular-nums" data-test="member-tpot50">{{ msText(row.tpot_p50) }}</span></template>
          <template #empty><TableEmpty :title="t('team.usage.empty')" /></template>
        </GxDataTable>
        <div v-if="unlisted" class="flex items-center justify-between gap-3 border-t border-border bg-canvas px-4 py-3 text-body" data-test="usage-unlisted">
          <span class="text-fg-muted">{{ t('team.usage.unlisted') }}</span>
          <span class="tabular-nums text-fg">
            {{ t('team.usage.requests') }} {{ formatNumber(result!.unlisted_usage.requests) }} · {{ t('team.usage.tokens') }} {{ formatNumber(result!.unlisted_usage.total_tokens) }} · {{ t('team.usage.cost') }} {{ formatMoney(result!.unlisted_cost, 4) }}
          </span>
        </div>
      </section>

      <section v-if="list.applied.value.subtree && (result?.by_team?.length ?? 0) > 0" class="overflow-hidden rounded-lg border border-border bg-surface" data-test="usage-teams">
        <GxDataTable :columns="teamColumns" :data="teamRows" row-key="team_id">
          <template #cell-name="{ row }"><span :style="{ paddingLeft: `${row.level * 16}px` }" class="font-medium text-fg">{{ row.name }}</span></template>
          <template #cell-requests="{ row }"><span class="tabular-nums">{{ formatNumber(row.requests) }}</span></template>
          <template #cell-total_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.total_tokens) }}</span></template>
          <template #cell-cost="{ row }"><span class="tabular-nums">{{ formatMoney(row.cost, 4) }}</span></template>
          <template #cell-subtree_cost="{ row }"><span class="tabular-nums">{{ formatMoney(row.subtree_cost, 4) }}</span></template>
        </GxDataTable>
      </section>
    </template>
  </Page>
</template>

<script setup lang="ts">
import { computed, h, onBeforeUnmount, reactive, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { teamUsage, teamUsageModels, teamUsageTrend, type TeamModels, type TeamTrend } from '@/api/team'
import { GxAlert, GxButton, GxDataTable, GxDateRangePicker, GxSkeleton, GxStatCard, GxTag, type Column } from '@/components/base'
import { BarChart, DonutChart, LineChart, METRIC_COLOURS } from '@/components/charts'
import { formatCompact, formatDate, formatHitRate, formatMoney, Page, QueryField, QueryFilter, Segmented, TableEmpty, TeamPicker } from '@/components/house'
import { GxIcon, type GxIconName } from '@/components/icons'
import { boolField, dateRangeField, idField } from '@/composables/listFields'
import { useListPage } from '@/composables/useListPage'
import { useTeamScope } from '@/composables/useTeamScope'
import { useSessionStore } from '@/stores/session'
import DashboardTabs from '@/views/dashboard/DashboardTabs.vue'
import { msText } from '@/views/dashboard/dashboardMetrics'

/**
 * 仪表盘 of a team (team administrators; the platform administrator at any team): totals, trend, split by
 * model, the members that used most, and the per-member and per-team tables, for one team (or its subtree)
 * and one date range. Three reads of the same row set, so their sums agree:
 * GET /teams/:id/usage, /usage/trend and /usage/models.
 */
const { t } = useI18n()
const session = useSessionStore()
const scope = useTeamScope()

/** usage.MaxRange: 93 days; the dates are inclusive, so at most 93 of them. */
const MAX_DAYS = 93
const DEFAULT_DAYS = 30

const ownTeamId = computed(() => session.member?.team.id ?? 0)
const rangeError = ref('')

const dayMs = 86400000
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs) + 1

/** The range in use: the URL's, or the last 30 days. */
function effective(r: { from: string; to: string }): { from: string; to: string } {
  if (r.from && r.to) return r
  const end = new Date()
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (DEFAULT_DAYS - 1))
  return { from: r.from || formatDate(start), to: r.to || formatDate(end) }
}

const list = useListPage({
  fields: { team: idField(), subtree: boolField(), range: dateRangeField() },
  fetch: async ({ filters, signal }) => {
    const { from, to } = effective(filters.range)
    // Checked here as well as in the picker: a deep link can carry any range.
    if (from > to) throw { message: t('team.usage.rangeInverted') }
    if (daysBetween(from, to) > MAX_DAYS) throw { message: t('team.usage.rangeTooLarge', { max: MAX_DAYS }) }
    const res = await teamUsage(filters.team ?? ownTeamId.value, { start: from, end: to, subtree: filters.subtree }, signal)
    // `extra` is kept by useListPage only for the response it accepts (a stale one is dropped).
    return { items: res.by_member, total: res.by_member.length, extra: res }
  }
})
const result = computed(() => list.extra.value)

const teamId = computed(() => list.applied.value.team ?? ownTeamId.value)
const range = computed(() => effective(list.filters.range))
const onTeam = (id: number | null) => list.apply({ team: id === null || id === ownTeamId.value ? null : id })

function onRange(r: { startDate: string; endDate: string }) {
  rangeError.value = ''
  if (daysBetween(r.startDate, r.endDate) > MAX_DAYS) {
    rangeError.value = t('team.usage.rangeTooLarge', { max: MAX_DAYS })
    return
  }
  void list.apply({ range: { from: r.startDate, to: r.endDate } })
}

/** 重置 clears the range and 含下级 but keeps the picked team (as on the members page). */
function onReset() {
  rangeError.value = ''
  void list.reset(['team'])
}

const initialLoading = computed(() => list.loading.value && result.value === null)
const refreshing = computed(() => list.loading.value && result.value !== null)

/* ---- trend and model split: the same team, subtree flag and range as the totals ---- */
type Metric = 'requests' | 'total_tokens' | 'cost'
const metric = ref<Metric>('requests')
/** The trend and the bars wear the metric's colour of every chart (metricColours.ts): requests navy, tokens blue, cost dark green. */
const METRIC_TONE = { requests: METRIC_COLOURS.requests, total_tokens: METRIC_COLOURS.tokens, cost: METRIC_COLOURS.cost } as const satisfies Record<Metric, unknown>
const granularity = ref<'day' | 'hour'>('day')
const metricOptions = computed<Array<{ value: Metric; label: string }>>(() => [
  { value: 'requests', label: t('team.usage.requests') },
  { value: 'total_tokens', label: t('team.usage.tokens') },
  { value: 'cost', label: t('team.usage.cost') }
])
/** usage.MaxHourlyRange: hourly buckets are served for at most 7 days (400 GATEX_HOURLY_RANGE_TOO_LARGE beyond). */
const HOURLY_MAX_DAYS = 7
const hourlyAllowed = computed(() => {
  const { from, to } = effective(list.applied.value.range)
  return from <= to && daysBetween(from, to) <= HOURLY_MAX_DAYS
})
const granularityOptions = computed<Array<{ value: 'day' | 'hour'; label: string; disabled?: boolean; reason?: string }>>(() => [
  { value: 'day', label: t('team.dashboard.byDay') },
  { value: 'hour', label: t('team.dashboard.byHour'), disabled: !hourlyAllowed.value, reason: t('team.dashboard.hourlyLimit', { max: HOURLY_MAX_DAYS }) }
])
// A range widened past the limit while 按小时 is on: back to days (before the trend is asked for again).
watch(hourlyAllowed, (ok) => {
  if (!ok && granularity.value === 'hour') granularity.value = 'day'
}, { flush: 'sync' })

/** What the charts ask for, or null while the range is one the server refuses (the page then shows why). */
const query = computed(() => {
  const f = list.applied.value
  const { from, to } = effective(f.range)
  if (from > to || daysBetween(from, to) > MAX_DAYS) return null
  return { team: f.team ?? ownTeamId.value, start: from, end: to, subtree: f.subtree }
})

interface Loaded<T> {
  loading: boolean
  error: string
  data: T | null
  controller: AbortController | null
}
const trend = reactive<Loaded<TeamTrend>>({ loading: true, error: '', data: null, controller: null })
const models = reactive<Loaded<TeamModels>>({ loading: true, error: '', data: null, controller: null })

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

function loadTrend(): Promise<void> | void {
  const q = query.value
  if (!q) return
  return run(trend, (signal) => teamUsageTrend(q.team, { start: q.start, end: q.end, subtree: q.subtree, granularity: granularity.value }, signal))
}
function loadModels(): Promise<void> | void {
  const q = query.value
  if (!q) return
  return run(models, (signal) => teamUsageModels(q.team, { start: q.start, end: q.end, subtree: q.subtree }, signal))
}
watch(() => JSON.stringify(query.value), () => (void loadTrend(), void loadModels()), { immediate: true })
watch(granularity, () => void loadTrend())
onBeforeUnmount(() => {
  trend.controller?.abort()
  models.controller?.abort()
})

const pad = (n: number) => String(n).padStart(2, '0')
/** `11-20`, or `11-20 14:00` for an hour; in the browser's zone, which is the one the buckets were asked in. */
function bucketLabel(iso: string, hourly: boolean): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const day = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return hourly ? `${day} ${pad(d.getHours())}:00` : day
}
const trendPoints = computed(() => (trend.data?.buckets ?? []).map((b) => ({ label: bucketLabel(b.start, trend.data?.granularity === 'hour'), value: b[metric.value] ?? 0 })))
const money4 = (n: number): string => formatMoney(n, 4)
const metricFormat = computed(() => (metric.value === 'cost' ? money4 : formatNumber))

/** The split is by cost; a range in which nothing was billed is split by requests instead. */
const modelsByCost = computed(() => (models.data?.totals.cost ?? 0) > 0)
const MODEL_SLICES = 6
const modelSlices = computed(() => {
  const value = (m: { cost: number; requests: number }) => (modelsByCost.value ? m.cost : m.requests)
  const rows = [...(models.data?.models ?? [])].sort((a, b) => value(b) - value(a))
  const head = rows.slice(0, MODEL_SLICES).map((m) => ({ label: m.model, value: value(m) }))
  const rest = rows.slice(MODEL_SLICES).reduce((s, m) => s + value(m), 0)
  return rest > 0 ? [...head, { label: t('team.dashboard.otherModels'), value: rest }] : head
})
const modelFormat = computed(() => (modelsByCost.value ? money4 : formatNumber))
const modelRows = computed(() => models.data?.models ?? [])
const modelColumns = computed<Column[]>(() => [
  { key: 'model', label: t('team.dashboard.model'), sortable: true },
  { key: 'requests', label: t('team.usage.requests'), sortable: true },
  { key: 'total_tokens', label: t('team.usage.tokens'), sortable: true },
  { key: 'cost', label: t('team.usage.cost'), sortable: true }
])

/* ---- members ---- */
/**
 * 输入 Token is all the input, the cache in it: the stored `input_tokens` is only the uncached part. The hit rate is null
 * without input. The member's TTFT (P50, P90) and TPOT (P50) are null without a sample (no streamed request), shown `-`.
 */
const memberRows = computed(() =>
  list.items.value.map((m) => {
    const total = m.input_tokens + m.cache_creation_tokens + m.cache_read_tokens
    return {
      ...m,
      total_input_tokens: total,
      cache_hit_rate: total > 0 ? (m.cache_read_tokens / total) * 100 : null,
      ttft_p50: m.latency?.ttft_p50_ms ?? null,
      ttft_p90: m.latency?.ttft_p90_ms ?? null,
      tpot_p50: m.latency?.tpot_p50_ms ?? null
    }
  })
)
const memberColumns = computed<Column[]>(() => [
  { key: 'display_name', label: t('team.usage.col.member'), sortable: true },
  ...(list.applied.value.subtree ? [{ key: 'team_code', label: t('team.members.team'), sortable: true }] : []),
  { key: 'requests', label: t('team.usage.requests'), sortable: true },
  { key: 'total_input_tokens', label: t('team.usage.col.input'), sortable: true },
  { key: 'cache_hit_rate', label: t('team.usage.col.cacheHitRate'), sortable: true },
  { key: 'output_tokens', label: t('team.usage.col.output'), sortable: true },
  { key: 'total_tokens', label: t('team.usage.tokens'), sortable: true },
  { key: 'cost', label: t('team.usage.cost'), sortable: true },
  { key: 'ttft_p50', label: t('dash.users.ttftP50'), sortable: true },
  { key: 'ttft_p90', label: t('dash.users.ttftP90'), sortable: true },
  { key: 'tpot_p50', label: t('dash.users.tpotP50'), sortable: true }
])

/** The ten members that used most: by cost, or by requests while nothing in the range was billed. */
const topByCost = computed(() => list.items.value.some((m) => m.cost > 0))
const topMembers = computed(() => {
  const value = (m: { cost: number; requests: number }) => (topByCost.value ? m.cost : m.requests)
  return [...list.items.value]
    .filter((m) => value(m) > 0)
    .sort((a, b) => value(b) - value(a))
    .slice(0, 10)
    .map((m) => ({ label: m.display_name || m.email, value: value(m) }))
})

const teamRows = computed(() => {
  const base = Math.min(...(result.value?.by_team ?? []).map((x) => x.path.split('/').filter(Boolean).length))
  return (result.value?.by_team ?? []).map((x) => ({ ...x, level: x.path.split('/').filter(Boolean).length - base }))
})
const teamColumns = computed<Column[]>(() => [
  { key: 'name', label: t('team.usage.col.team') },
  { key: 'requests', label: t('team.usage.requests') },
  { key: 'total_tokens', label: t('team.usage.tokens') },
  { key: 'cost', label: t('team.usage.col.ownCost') },
  { key: 'subtree_cost', label: t('team.usage.col.subtreeCost') }
])

/** The bucket of soft-deleted members / teams, which have no row of their own. */
const unlisted = computed(() => !!result.value && (result.value.unlisted_usage.requests > 0 || result.value.unlisted_cost > 0))
/** Requests count every record, cost only billed ones: say so only when the screen shows the effect. */
const zeroCostHint = computed(() => memberRows.value.some((r) => r.requests > 0 && r.cost === 0))

const formatNumber = (n: number): string => (n || 0).toLocaleString('en-US')
const icon = (name: GxIconName) => (_p: unknown, { attrs }: { attrs: Record<string, unknown> }) => h(GxIcon, { name, ...attrs })
</script>

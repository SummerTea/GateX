<template>
  <div class="grid grid-cols-1 gap-4 xl:grid-cols-3" data-test="ops-trends">
    <!-- 吞吐趋势: requests per second on the left, thousands of tokens per second on the right -->
    <OpsCard :title="t('ops.chart.throughput')" class="xl:col-span-2" data-test="ops-throughput-trend">
      <template #action><span v-if="staleThroughput" class="text-caption text-warning-700" data-test="ops-stale-throughput-trend">{{ staleThroughput }}</span></template>
      <!-- Click a group (or, without groups, a platform) to make it the page's filter. -->
      <div v-if="chips.length && !throughputEmpty" class="mb-3 flex flex-wrap gap-2" data-test="ops-chips">
        <button
          v-for="c in chips"
          :key="c.key"
          type="button"
          :title="c.title"
          class="inline-flex h-6 items-center gap-2 rounded-full border border-border-strong bg-surface px-2.5 text-caption text-fg hover:bg-canvas-hover"
          data-test="ops-chip"
          @click="c.pick()"
        >
          <span class="max-w-[160px] truncate">{{ c.label }}</span>
          <span class="tabular-nums text-fg-muted">{{ formatNumber(c.count) }}</span>
        </button>
      </div>
      <GxSkeleton v-if="!snapshot && !snapshotError" height="180px" />
      <PanelError v-else-if="!snapshot" :message="snapshotError" data-test="ops-snapshot-error" @retry="emit('retrySnapshot')" />
      <p v-else-if="throughputEmpty" class="flex h-[180px] items-center justify-center text-body text-fg-muted" data-test="ops-throughput-empty">{{ t('ops.chart.emptyRequests') }}</p>
      <LineChart v-else :series="throughputSeries" area :height="180" :aria-label="t('ops.chart.throughput')" :format-value="rate" />
    </OpsCard>

    <!-- 错误趋势: the three counts, with their totals in the legend -->
    <OpsCard :title="t('ops.chart.errors')" data-test="ops-error-trend">
      <template #action><span v-if="staleErrors" class="text-caption text-warning-700" data-test="ops-stale-error-trend">{{ staleErrors }}</span></template>
      <GxSkeleton v-if="!snapshot && !snapshotError" height="180px" />
      <PanelError v-else-if="!snapshot" :message="snapshotError" data-test="ops-error-trend-error" @retry="emit('retrySnapshot')" />
      <p v-else-if="errorsEmpty" class="flex h-[180px] items-center justify-center text-body text-fg-muted" data-test="ops-error-trend-empty">{{ t('ops.chart.emptyErrors') }}</p>
      <LineChart v-else :series="errorSeries" :height="180" :aria-label="t('ops.chart.errors')" :format-value="formatNumber" />
    </OpsCard>

    <!-- 平均账号切换趋势: the last five hours, whatever the page's window is -->
    <OpsCard :title="`${t('ops.chart.switchTrend')} · ${t('ops.chart.switchWindow')}`" class="xl:col-span-3" data-test="ops-switch-trend">
      <template #action><span v-if="staleSwitch" class="text-caption text-warning-700" data-test="ops-stale-switch-trend">{{ staleSwitch }}</span></template>
      <GxSkeleton v-if="switchLoading && !switchTrend" height="140px" />
      <PanelError v-else-if="switchError && !switchTrend" :message="switchError" data-test="ops-switch-error" @retry="emit('retrySwitch')" />
      <p v-else-if="switchEmpty" class="flex h-[140px] items-center justify-center text-body text-fg-muted" data-test="ops-switch-empty">{{ t('ops.chart.emptyRequests') }}</p>
      <LineChart v-else :series="switchSeries" area :height="140" :aria-label="t('ops.chart.switchTrend')" :format-value="(n) => n.toFixed(3)" />
    </OpsCard>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OpsSnapshot, OpsThroughputTrend } from '@/api/ops'
import { GxSkeleton } from '@/components/base'
import { LineChart, type ChartSeries } from '@/components/charts'
import { formatNumber } from '@/components/house'
import { platformLabel } from '@/api/limits'
import PanelError from '@/views/dashboard/PanelError.vue'
import { num } from './loaded'
import { bucketLabel } from './opsFilters'
import OpsCard from './OpsCard.vue'

/**
 * The three trends: throughput (QPS against TPS in thousands, two axes), the errors on their SLA basis
 * (requests that count, upstream without 429/529, business-limited) and the account switch rate of the last five
 * hours. A chip names a group or platform of the window; clicking it makes it the page's filter.
 */
const props = defineProps<{
  snapshot: OpsSnapshot | null
  snapshotError: string
  switchTrend: OpsThroughputTrend | null
  switchLoading: boolean
  switchError: string
  /** The window is longer than a day: the x axis carries the date. */
  longWindow: boolean
  staleThroughput: string
  staleErrors: string
  staleSwitch: string
}>()
const emit = defineEmits<{ (e: 'selectPlatform', platform: string): void; (e: 'selectGroup', id: number): void; (e: 'retrySnapshot'): void; (e: 'retrySwitch'): void }>()
const { t } = useI18n()

const rate = (v: number): string => (v >= 100 ? formatNumber(v) : String(Number(v.toFixed(2))))

const trend = computed(() => props.snapshot?.throughput_trend)
const throughputSeries = computed<ChartSeries[]>(() => {
  const pts = trend.value?.points ?? []
  const label = (p: { bucket_start: string }) => bucketLabel(p.bucket_start, props.longWindow)
  return [
    { key: 'qps', label: t('ops.qps'), points: pts.map((p) => ({ label: label(p), value: num(p.qps) })) },
    { key: 'tps', label: t('ops.tpsK'), axis: 'right', colour: 1, formatValue: (n) => n.toFixed(1), points: pts.map((p) => ({ label: label(p), value: num(p.tps) / 1000 })) }
  ]
})

/** Nothing was requested (or failed) in the window: an empty chart says so, instead of a flat zero line with a "1" on its axis. */
const throughputEmpty = computed(() => (trend.value?.points ?? []).reduce((s, p) => s + num(p.request_count), 0) <= 0)
const errorsEmpty = computed(() => (props.snapshot?.error_trend?.points ?? []).reduce((s, p) => s + num(p.error_count_sla) + num(p.upstream_error_count_excl_429_529) + num(p.business_limited_count), 0) <= 0)
const switchEmpty = computed(() => (props.switchTrend?.points ?? []).reduce((s, p) => s + num(p.request_count), 0) <= 0)

const chips = computed(() => {
  const groups = trend.value?.top_groups ?? []
  if (groups.length > 0) return groups.map((g) => ({ key: `g${g.group_id}`, label: g.group_name || `#${g.group_id}`, count: num(g.request_count), title: t('ops.chart.pickGroup', { name: g.group_name || g.group_id }), pick: () => emit('selectGroup', g.group_id) }))
  return (trend.value?.by_platform ?? []).map((p) => ({ key: `p${p.platform}`, label: platformLabel(p.platform), count: num(p.request_count), title: t('ops.chart.pickPlatform', { name: platformLabel(p.platform) }), pick: () => emit('selectPlatform', p.platform) }))
})

const errorSeries = computed<ChartSeries[]>(() => {
  const pts = props.snapshot?.error_trend?.points ?? []
  const series = (key: string, text: string, pick: (p: (typeof pts)[number]) => number, extra: Partial<ChartSeries> = {}): ChartSeries => {
    const points = pts.map((p) => ({ label: bucketLabel(p.bucket_start, props.longWindow), value: num(pick(p)) }))
    return { key, label: `${text} ${formatNumber(points.reduce((s, p) => s + p.value, 0))}`, points, ...extra }
  }
  return [
    series('sla', t('ops.chart.errorsSla'), (p) => p.error_count_sla, { colour: 3 }),
    series('upstream', t('ops.chart.upstreamExcl'), (p) => p.upstream_error_count_excl_429_529, { colour: 2 }),
    series('limited', t('ops.chart.businessLimited'), (p) => p.business_limited_count, { colour: 4, dashed: true })
  ]
})

/** Account switches per request in each bucket (0 for a bucket without requests). */
const switchSeries = computed<ChartSeries[]>(() => [
  {
    key: 'switch',
    label: t('ops.chart.switchRate'),
    points: (props.switchTrend?.points ?? []).map((p) => ({ label: bucketLabel(p.bucket_start, false), value: num(p.request_count) > 0 ? num(p.switch_count) / num(p.request_count) : 0 }))
  }
])
</script>

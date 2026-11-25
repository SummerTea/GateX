<template>
  <div class="grid grid-cols-1 gap-4 xl:grid-cols-3" data-test="ops-trends">
    <OpsThroughputCard
      class="xl:col-span-2"
      :snapshot="snapshot"
      :error="snapshotError"
      :long-window="longWindow"
      :stale="staleThroughput"
      @select-platform="(p) => emit('selectPlatform', p)"
      @select-group="(id) => emit('selectGroup', id)"
      @retry="emit('retrySnapshot')"
    />
    <OpsErrorTrendCard :snapshot="snapshot" :error="snapshotError" :long-window="longWindow" :stale="staleErrors" @retry="emit('retrySnapshot')" />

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
import PanelError from '@/views/dashboard/PanelError.vue'
import { num } from './loaded'
import { bucketLabel } from './opsFilters'
import OpsCard from './OpsCard.vue'
import OpsErrorTrendCard from './OpsErrorTrendCard.vue'
import OpsThroughputCard from './OpsThroughputCard.vue'

/**
 * The three trends: throughput and the errors (OpsThroughputCard, OpsErrorTrendCard, which the dashboard shows
 * too) and the account switch rate of the last five hours. A chip of the throughput names a group or platform
 * of the window; clicking it makes it the page's filter.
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

const switchEmpty = computed(() => (props.switchTrend?.points ?? []).reduce((s, p) => s + num(p.request_count), 0) <= 0)

/** Account switches per request in each bucket (0 for a bucket without requests). */
const switchSeries = computed<ChartSeries[]>(() => [
  {
    key: 'switch',
    label: t('ops.chart.switchRate'),
    points: (props.switchTrend?.points ?? []).map((p) => ({ label: bucketLabel(p.bucket_start, false), value: num(p.request_count) > 0 ? num(p.switch_count) / num(p.request_count) : 0 }))
  }
])
</script>

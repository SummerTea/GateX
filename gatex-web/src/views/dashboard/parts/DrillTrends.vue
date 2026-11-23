<template>
  <section class="grid grid-cols-1 gap-4 xl:grid-cols-3" data-test="drill-trends">
    <div v-for="c in cards" :key="c.key" class="min-w-0 rounded-lg border border-border bg-surface p-4" :data-test="`drill-trend-${c.key}`">
      <h3 class="mb-3 text-body font-medium text-fg">{{ c.title }}</h3>
      <GxSkeleton v-if="state.loading && !state.data" height="200px" />
      <PanelError v-else-if="state.error" :message="state.error" :data-test="`drill-trend-${c.key}-error`" @retry="emit('retry')" />
      <template v-else>
        <LineChart :series="c.series" :height="180" :aria-label="c.title" :format-value="c.format" />
        <PanelError v-if="c.key === 'latency' && latencyError" class="mt-2" :message="latencyError" data-test="drill-trend-latency-read-error" @retry="emit('retry-latency')" />
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxSkeleton } from '@/components/base'
import { LineChart } from '@/components/charts'
import type { ChartSeries } from '@/components/charts/scale'
import { formatCompact, formatNumber } from '@/components/house'
import { msText, type TrendRow } from '../dashboardMetrics'
import type { PanelView } from '../panel'
import PanelError from '../PanelError.vue'

/**
 * The three trends of a drill-down page: tokens (input, output, cache write, cache read), requests, and latency
 * (mean first-token time and mean response time, GateX's; a bucket without a sample is a gap).
 */
const props = defineProps<{ state: PanelView<TrendRow[]>; latencyError: string }>()
const emit = defineEmits<{ (e: 'retry'): void; (e: 'retry-latency'): void }>()
const { t } = useI18n()

const cards = computed(() => {
  const rows = props.state.data ?? []
  const pick = (f: (r: TrendRow) => number) => rows.map((r) => ({ label: r.label, value: f(r) }))
  const some = (f: (r: TrendRow) => boolean): boolean => rows.some(f)
  const token: ChartSeries[] = some((r) => r.totalTokens > 0)
    ? [
        { key: 'input', label: t('dash.trend.input'), points: pick((r) => r.input) },
        { key: 'output', label: t('dash.trend.output'), points: pick((r) => r.output) },
        { key: 'cacheWrite', label: t('dash.trend.cacheWrite'), points: pick((r) => r.cacheCreation) },
        { key: 'cacheRead', label: t('dash.trend.cacheRead'), points: pick((r) => r.cacheRead), colour: 4 }
      ]
    : []
  const requests: ChartSeries[] = some((r) => r.requests > 0) ? [{ key: 'requests', label: t('dash.drill.requests'), points: pick((r) => r.requests) }] : []
  const latency: ChartSeries[] =
    !props.latencyError && some((r) => r.avgTtft !== null || r.avgDuration !== null)
      ? [
          { key: 'ttft', label: t('dash.trend.avgTtft'), points: rows.map((r) => ({ label: r.label, value: r.avgTtft ?? Number.NaN })) },
          { key: 'duration', label: t('dash.trend.avgDuration'), points: rows.map((r) => ({ label: r.label, value: r.avgDuration ?? Number.NaN })), colour: 2 }
        ]
      : []
  return [
    { key: 'token', title: t('dash.trend.tokens'), series: token, format: formatCompact },
    { key: 'requests', title: t('dash.drill.requestTrend'), series: requests, format: formatNumber },
    { key: 'latency', title: t('dash.drill.latencyTrend'), series: latency, format: msText }
  ]
})
</script>

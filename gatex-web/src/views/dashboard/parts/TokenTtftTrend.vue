<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="dash-ttft-trend">
    <h3 class="mb-3 flex items-center text-body font-medium text-fg">
      {{ t('dash.trend.ttft') }}
      <GxTooltip trigger="click" :content="t('dash.trend.ttftHelp')">
        <template #trigger>
          <button type="button" :title="t('dash.trend.ttftHelp')" :aria-label="t('dash.trend.ttft')" class="inline-flex rounded text-icon hover:text-brand-500" data-test="ttft-help-trigger"><GxIcon name="info" /></button>
        </template>
      </GxTooltip>
    </h3>
    <GxSkeleton v-if="state.loading && !state.data" height="220px" />
    <PanelError v-else-if="state.error" :message="state.error" data-test="dash-ttft-trend-error" @retry="emit('retry')" />
    <template v-else>
      <LineChart :series="series" area :height="200" :aria-label="t('dash.trend.ttft')" />
      <PanelError v-if="latencyError" class="mt-2" :message="latencyError" data-test="dash-ttft-latency-error" @retry="emit('retry-latency')" />
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxSkeleton, GxTooltip } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { LineChart } from '@/components/charts'
import type { ChartSeries } from '@/components/charts/scale'
import { formatCompact } from '@/components/house'
import { msText, type TrendRow } from '../dashboardMetrics'
import type { PanelView } from '../panel'
import PanelError from '../PanelError.vue'

/**
 * 总 Token 与 TTFT 趋势: upstream's tokens per bucket (left axis) with GateX's mean first-token time per bucket
 * (right axis), merged by the bucket key. A bucket without a streamed sample is a gap in the TTFT line, not a zero.
 * When only the latency read fails the tokens are still drawn, with the error and its retry under the chart.
 */
const props = defineProps<{ state: PanelView<TrendRow[]>; latencyError: string }>()
const emit = defineEmits<{ (e: 'retry'): void; (e: 'retry-latency'): void }>()
const { t } = useI18n()

const series = computed<ChartSeries[]>(() => {
  const rows = props.state.data ?? []
  const nonEmpty = rows.some((r) => r.totalTokens > 0 || r.avgTtft !== null)
  if (!nonEmpty) return []
  const out: ChartSeries[] = [{ key: 'tokens', label: t('dash.trend.totalTokens'), points: rows.map((r) => ({ label: r.label, value: r.totalTokens })), formatValue: formatCompact }]
  if (!props.latencyError) out.push({ key: 'ttft', label: t('dash.trend.avgTtft'), axis: 'right', colour: 2, points: rows.map((r) => ({ label: r.label, value: r.avgTtft ?? Number.NaN })), formatValue: msText })
  return out
})
</script>

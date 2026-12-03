<template>
  <section class="gx-card min-w-0 p-4" data-test="dash-ttft-trend">
    <CardHeader :title="t('dash.trend.ttft')" :subtitle="t('dash.trend.ttftSubtitle')">
      <template #help>
        <GxTooltip trigger="click" :content="t('dash.trend.ttftHelp')">
          <template #trigger>
            <button type="button" :title="t('dash.trend.ttftHelp')" :aria-label="t('dash.trend.ttft')" class="gx-btn gx-btn-text h-5 w-5 min-w-0 p-0 text-caption font-normal text-tertiary hover:text-brand-500" data-test="ttft-help-trigger"><GxIcon name="info" /></button>
          </template>
        </GxTooltip>
      </template>
    </CardHeader>
    <GxSkeleton v-if="state.loading && !state.data" height="280px" />
    <PanelError v-else-if="state.error" :message="state.error" data-test="dash-ttft-trend-error" @retry="emit('retry')" />
    <LineChart v-else :series="series" :height="220" :aria-label="t('dash.trend.ttft')" />
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxSkeleton, GxTooltip } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { LineChart } from '@/components/charts'
import type { ChartSeries } from '@/components/charts/scale'
import { CardHeader, formatCompact } from '@/components/house'
import { formatTokens, msText, msTick, type TrendRow } from '../dashboardMetrics'
import type { PanelView } from '../panel'
import PanelError from '../PanelError.vue'

/**
 * 首 Token 延迟与 Prefill 输入: per bucket, the first-token P50 and P90 (left axis, ms) beside the mean prefill input of
 * the same requests (right axis, tokens): the uncached input plus the cache writes, what the model processes before
 * its first token. Read together they tell a slow first token that follows longer prompts from one that does not
 * (queueing, a slow upstream). Only GateX's latency trend feeds it. A bucket without a streamed sample is a gap, not
 * a zero.
 */
const props = defineProps<{ state: PanelView<TrendRow[]> }>()
const emit = defineEmits<{ (e: 'retry'): void }>()
const { t } = useI18n()

const gap = (v: number | null): number => v ?? Number.NaN

const series = computed<ChartSeries[]>(() => {
  const rows = props.state.data ?? []
  if (!rows.some((r) => r.ttftSamples > 0)) return []
  return [
    { key: 'p50', label: t('dash.trend.ttftP50'), points: rows.map((r) => ({ label: r.label, value: gap(r.ttftP50) })), formatValue: msText, formatTick: msTick },
    { key: 'p90', label: t('dash.trend.ttftP90'), dashed: true, points: rows.map((r) => ({ label: r.label, value: gap(r.ttftP90) })), formatValue: msText, formatTick: msTick },
    { key: 'prefill', label: t('dash.trend.prefill'), axis: 'right', colour: 2, points: rows.map((r) => ({ label: r.label, value: gap(r.prefillInput) })), formatValue: formatCompact, formatTick: formatTokens }
  ]
})
</script>

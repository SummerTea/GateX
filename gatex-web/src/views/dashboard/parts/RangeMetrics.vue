<template>
  <section class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="dash-range-cards">
    <!-- 区间请求 / Token -->
    <PanelError v-if="tokens.error" class="sm:col-span-2 xl:col-span-3" :message="tokens.error" data-test="dash-tokens-error" @retry="emit('retry-tokens')" />
    <template v-else-if="!tokens.data">
      <div v-for="i in 3" :key="i" class="flex h-[96px] items-center rounded-lg border border-border bg-surface p-4 shadow-card"><GxSkeleton height="20px" width="60%" /></div>
    </template>
    <template v-else>
      <GxStatCard :title="t('dash.range.requestsTokens')" :value="formatNumber(tokens.data.requests)" :help="t('dash.range.requestsTokensHelp')" :icon="iconOf('chartBar')" icon-variant="brand" data-test="dash-card-requests">
        <template #hint>
          <div class="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 tabular-nums">
            <template v-for="r in tokenRows" :key="r.label">
              <span>{{ r.label }}</span>
              <span class="text-right">{{ formatCompact(r.value) }}</span>
            </template>
          </div>
        </template>
      </GxStatCard>
      <GxStatCard :title="t('dash.range.isl')" :value="sequence" :help="t('dash.range.islHelp')" :icon="iconOf('arrowUp')" icon-variant="warning" data-test="dash-card-isl">
        <template #hint>
          <p v-if="latency.error" class="text-danger-500" data-test="dash-rate-error">{{ latency.error }}</p>
          <p v-else-if="!latency.data" aria-hidden="true">…</p>
          <p v-else-if="!rate" data-test="dash-rate-none">{{ t('dash.range.noStream') }}</p>
          <div v-else class="space-y-0.5">
            <p class="tabular-nums" data-test="dash-rate-avg">{{ t('dash.range.average') }} {{ rateText(latency.data.tokens_per_second.avg) }} Token/s</p>
            <PercentileGrid :rows="[rate]" />
          </div>
        </template>
      </GxStatCard>
      <GxStatCard :title="t('dash.range.cacheHit')" :value="`${tokens.data.cacheHitRate.toFixed(1)}%`" :hint="t('dash.range.cacheDetail', { read: formatCompact(tokens.data.cacheRead), input: formatCompact(tokens.data.totalInput) })" :help="t('dash.range.cacheHitHelp')" :icon="iconOf('inbox')" icon-variant="success" data-test="dash-card-cache" />
    </template>

    <!-- 区间 TTFT / TPOT -->
    <PanelError v-if="latency.error" :message="latency.error" data-test="dash-latency-error" @retry="emit('retry-latency')" />
    <div v-else-if="!latency.data" class="flex h-[96px] items-center rounded-lg border border-border bg-surface p-4 shadow-card"><GxSkeleton height="20px" width="60%" /></div>
    <GxStatCard v-else :title="t('dash.range.latency')" :value="latencyValue" :help="t('dash.range.latencyHelp')" :icon="iconOf('clock')" icon-variant="danger" data-test="dash-card-latency">
      <template #hint>
        <p v-if="latencyRowsList.length === 0" data-test="dash-latency-none">{{ t('dash.range.noStream') }}</p>
        <PercentileGrid v-else :rows="latencyRowsList" />
      </template>
    </GxStatCard>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LatencySummary } from '@/api/dashboardAdmin'
import { GxSkeleton, GxStatCard } from '@/components/base'
import { formatCompact, formatNumber } from '@/components/house'
import { DASH, latencyRows, msText, rateRow, rateText, type TokenTotals } from '../dashboardMetrics'
import type { PanelView } from '../panel'
import PanelError from '../PanelError.vue'
import { iconOf } from './icon'
import PercentileGrid from './PercentileGrid.vue'

/**
 * 区间卡: the figures of the window. Requests and tokens are summed from upstream's trend; ISL / OSL and the
 * cache hit rate are computed from those sums (AIStack's definitions); the output rate, TTFT, TPOT and request
 * time with their percentiles come from GateX's latency-summary. The two sources fail on their own.
 */
const props = defineProps<{ tokens: PanelView<TokenTotals>; latency: PanelView<LatencySummary> }>()
const emit = defineEmits<{ (e: 'retry-tokens'): void; (e: 'retry-latency'): void }>()
const { t } = useI18n()

const tokenRows = computed(() => {
  const d = props.tokens.data
  // The input without the cache, the cache on its own line (read and write), the output; they add up to the total.
  return d ? [{ label: t('dash.range.input'), value: d.input }, { label: t('dash.range.cache'), value: d.cacheRead + d.cacheCreation }, { label: t('dash.range.output'), value: d.output }, { label: t('dash.range.total'), value: d.total }] : []
})
const sequence = computed(() => {
  const d = props.tokens.data
  return d?.isl === undefined ? `${DASH} / ${DASH}` : `${formatCompact(d.isl)} / ${formatCompact(d.osl ?? 0)}`
})
const rate = computed(() => (props.latency.data ? rateRow(props.latency.data.tokens_per_second, 'Token/s') : null))
const latencyRowsList = computed(() => (props.latency.data ? latencyRows(props.latency.data, { ttft: 'TTFT', tpot: 'TPOT', duration: t('dash.range.duration') }) : []))
const latencyValue = computed(() => `${msText(props.latency.data?.ttft.avg_ms)} / ${msText(props.latency.data?.tpot.avg_ms)}`)
</script>

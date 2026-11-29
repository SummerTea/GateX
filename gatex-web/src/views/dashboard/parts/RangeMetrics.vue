<template>
  <section class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="dash-range-cards">
    <!-- 区间请求 / Token -->
    <PanelError v-if="tokens.error" class="sm:col-span-2 xl:col-span-3" :message="tokens.error" data-test="dash-tokens-error" @retry="emit('retry-tokens')" />
    <template v-else-if="!tokens.data">
      <div v-for="i in 3" :key="i" class="gx-card flex h-[108px] flex-col justify-center gap-3 px-4 py-3"><GxSkeleton height="16px" width="40%" /><GxSkeleton height="20px" width="55%" /></div>
    </template>
    <template v-else>
      <!-- Total Token first, the request count beside it, the same size; the parts of the total below. -->
      <GxStatCard :title="t('dash.range.requestsTokens')" value="" :help="t('dash.range.requestsTokensHelp')" :icon="iconOf('lightning')" icon-variant="brand" data-test="dash-card-requests">
        <template #value>
          <span class="tabular-nums" data-test="dash-total">{{ formatCompact(tokens.data.total) }}</span>
          <span class="tabular-nums" data-test="dash-requests">{{ formatNumber(tokens.data.requests) }}</span>
        </template>
        <template #hint>
          <div class="flex flex-wrap gap-x-3 tabular-nums" data-test="dash-token-parts">
            <span v-for="r in tokenRows" :key="r.label">{{ r.label }} {{ formatCompact(r.value) }}</span>
          </div>
        </template>
      </GxStatCard>
      <!-- ISL / OSL and the average rate (1000 / the average TPOT of the TTFT / TPOT card), the same size. -->
      <GxStatCard :title="t('dash.range.isl')" value="" :help="t('dash.range.islHelp')" :icon="iconOf('databaseSeal')" icon-variant="warning" data-test="dash-card-isl">
        <template #value>
          <span class="tabular-nums" data-test="dash-sequence">{{ sequence }}</span>
          <span class="tabular-nums" data-test="dash-rate-avg">{{ averageRate }}<span v-if="averageRate !== DASH" class="ml-1 text-caption font-normal text-ink-500">Token/s</span></span>
        </template>
        <template #hint>
          <p v-if="latency.error" class="text-danger-500" data-test="dash-rate-error">{{ latency.error }}</p>
          <p v-else-if="latency.data && averageRate === DASH" data-test="dash-rate-none">{{ t('dash.range.noStream') }}</p>
        </template>
      </GxStatCard>
      <GxStatCard :title="t('dash.range.cacheHit')" :value="`${tokens.data.cacheHitRate.toFixed(1)}%`" :hint="t('dash.range.cacheDetail', { read: formatCompact(tokens.data.cacheRead), input: formatCompact(tokens.data.totalInput) })" :help="t('dash.range.cacheHitHelp')" :icon="iconOf('databaseSeal')" icon-variant="success" data-test="dash-card-cache" />
    </template>

    <!-- 区间 TTFT / TPOT -->
    <PanelError v-if="latency.error" :message="latency.error" data-test="dash-latency-error" @retry="emit('retry-latency')" />
    <div v-else-if="!latency.data" class="gx-card flex h-[108px] flex-col justify-center gap-3 px-4 py-3"><GxSkeleton height="16px" width="40%" /><GxSkeleton height="20px" width="55%" /></div>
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
import { DASH, latencyRows, msText, rateOfTpot, rateText, tpotText, type TokenTotals } from '../dashboardMetrics'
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
  // The input without the cache, the cache (read and write), the output; they add up to the total, which is the headline.
  return d ? [{ label: t('dash.range.input'), value: d.input }, { label: t('dash.range.cache'), value: d.cacheRead + d.cacheCreation }, { label: t('dash.range.output'), value: d.output }] : []
})
const sequence = computed(() => {
  const d = props.tokens.data
  return d?.isl === undefined ? `${DASH} / ${DASH}` : `${formatCompact(d.isl)} / ${formatCompact(d.osl ?? 0)}`
})
/** The average rate: 1000 / the average TPOT (the one the TTFT / TPOT card shows), so the two cards agree; a dash without a TPOT, `…` while it is read. */
const averageRate = computed(() => (props.latency.data ? rateText(rateOfTpot(props.latency.data.tpot.avg_ms)) : props.latency.error ? DASH : '…'))
const latencyRowsList = computed(() => (props.latency.data ? latencyRows(props.latency.data, { ttft: 'TTFT', tpot: 'TPOT', rate: 'Token/s', duration: t('dash.range.duration') }) : []))
const latencyValue = computed(() => `${msText(props.latency.data?.ttft.avg_ms)} / ${tpotText(props.latency.data?.tpot.avg_ms)}`)
</script>

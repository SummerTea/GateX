<template>
  <GxDrawer :show="!!provider" :title="provider ? `${providerName(provider)} · ${model}` : ''" size="lg" @close="emit('close')">
    <div v-if="provider" class="space-y-5" data-test="provider-drawer">
      <p class="text-caption text-fg-muted tabular-nums" data-test="provider-window">{{ rangeText(range) }}</p>

      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4" data-test="provider-cards">
        <GxStatCard :title="t('dash.south.requests')" :value="formatNumber(provider.requests)" :hint="`${t('dash.south.upstreamErrors')} ${failedText}`" data-test="provider-card-requests" />
        <GxStatCard :title="t('dash.south.successRate')" :value="success" :hint="why" data-test="provider-card-success" />
        <GxStatCard title="ISL / OSL" :value="`${compact(provider.isl)} / ${compact(provider.osl)}`" data-test="provider-card-islosl" />
        <GxStatCard :title="t('dash.south.cacheHit')" :value="pctText(provider.cache_hit_rate)" data-test="provider-card-cache" />
        <GxStatCard :title="t('dash.south.input')" :value="formatCompact(provider.prompt_tokens)" data-test="provider-card-input" />
        <GxStatCard :title="t('dash.south.output')" :value="formatCompact(provider.output_tokens)" data-test="provider-card-output" />
        <GxStatCard :title="t('dash.south.total')" :value="formatCompact(provider.total_tokens)" data-test="provider-card-total" />
        <GxStatCard :title="t('dash.south.share')" :value="pctText(provider.token_share)" data-test="provider-card-share" />
      </div>

      <section>
        <h4 class="mb-2 text-body font-medium text-fg">{{ t('dash.south.distribution') }}</h4>
        <div class="overflow-x-auto rounded border border-border">
          <table class="w-full min-w-[480px] text-caption" data-test="provider-percentiles">
            <thead class="bg-surface-2 text-fg-muted">
              <tr>
                <th class="px-3 py-2 text-left font-medium" />
                <th v-for="c in COLUMNS" :key="c.key" class="px-3 py-2 text-right font-medium" :class="c.key === percentile ? 'bg-brand-50 text-brand-600' : ''" :data-selected="c.key === percentile ? 'true' : undefined">{{ c.label }}</th>
                <th class="px-3 py-2 text-right font-medium">{{ t('dash.south.samples') }}</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              <tr v-for="r in distRows" :key="r.key" :data-test="`provider-dist-${r.key}`">
                <td class="px-3 py-2 text-fg">{{ r.label }}</td>
                <td v-for="c in COLUMNS" :key="c.key" class="px-3 py-2 text-right tabular-nums text-fg" :class="c.key === percentile ? 'bg-brand-50 font-medium' : ''">{{ r.show(r.dist[c.key]) }}</td>
                <td class="px-3 py-2 text-right tabular-nums text-fg-muted">{{ formatNumber(r.dist.samples) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section data-test="provider-bar">
        <h4 class="mb-2 text-body font-medium text-fg">{{ t('dash.south.ttftBar') }}</h4>
        <TimeBar :buckets="provider.bar" tall />
        <div class="mt-1 flex items-center justify-between gap-3 text-caption text-fg-muted">
          <span class="tabular-nums">{{ provider.bar[0]?.start ?? '' }}</span>
          <ul class="flex flex-wrap items-center justify-center gap-x-3 gap-y-1" data-test="provider-legend">
            <li v-for="l in LEGEND" :key="l.tone" class="inline-flex items-center gap-1.5"><span class="h-2 w-2 rounded-sm" :class="TONE_CLASS[l.tone]" />{{ l.label }}</li>
          </ul>
          <span class="tabular-nums">{{ provider.bar[provider.bar.length - 1]?.start ?? '' }}</span>
        </div>
      </section>

      <section data-test="provider-trends">
        <GxSkeleton v-if="detail.loading && !detail.data" height="220px" />
        <p v-else-if="unknown" class="flex h-[120px] items-center justify-center text-body text-fg-muted" data-test="provider-detail-unknown">{{ DASH }}</p>
        <PanelError v-else-if="detail.error" :message="detail.error" data-test="provider-detail-error" @retry="loadDetail" />
        <template v-else-if="detail.data">
          <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div v-for="c in charts" :key="c.key" class="min-w-0 rounded-lg border border-border p-3" :data-test="`provider-chart-${c.key}`">
              <h4 class="mb-2 text-body font-medium text-fg">{{ c.title }}</h4>
              <LineChart :series="c.series" :height="140" :aria-label="c.title" :format-value="c.format" />
            </div>
          </div>
          <section v-if="detail.data.mapping_chains.length" class="mt-4" data-test="provider-chains">
            <h4 class="mb-2 text-body font-medium text-fg">{{ t('dash.south.chains') }}</h4>
            <ul class="divide-y divide-border rounded border border-border text-caption">
              <li v-for="m in detail.data.mapping_chains" :key="m.chain" class="flex items-center justify-between gap-3 px-3 py-2" data-test="provider-chain">
                <span class="min-w-0 truncate text-fg" :title="m.chain">{{ m.chain }}</span>
                <span class="shrink-0 tabular-nums text-fg-muted">{{ formatNumber(m.requests) }}</span>
              </li>
            </ul>
          </section>
        </template>
      </section>
    </div>
  </GxDrawer>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { getProviderDetail, type Dist, type ErrorsInfo, type PercentileKey, type ProviderDetail, type ProviderStat } from '@/api/dashboardAdmin'
import { GxDrawer, GxSkeleton, GxStatCard } from '@/components/base'
import { LineChart } from '@/components/charts'
import type { ChartSeries } from '@/components/charts/scale'
import { formatCompact, formatNumber } from '@/components/house'
import { loaded } from '@/views/platform/ops/loaded'
import { DASH, msText, rateText } from '../dashboardMetrics'
import { gatexWindow, rangeText, type DashRange, type Granularity } from '../dashboardRange'
import { runPanel } from '../panel'
import PanelError from '../PanelError.vue'
import { errorsReasonKey, pctText, providerName, successText, TONE_CLASS, tpotMs, type BarTone } from '../southMetrics'
import TimeBar from './TimeBar.vue'

/**
 * 供应商详情 (the drawer a row of 南向分布 opens): the figures of the row (already read, so they never wait), the
 * distribution of its latency and rate, the time bar with its legend, and what the detail read adds: the trends of the
 * account and the model mapping chains it served. The detail is its own read, with its own error and retry.
 */
const props = defineProps<{ provider: ProviderStat | null; model: string; range: DashRange; granularity: Granularity; errors: ErrorsInfo | null; percentile: PercentileKey }>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t } = useI18n()

const compact = (v: number | null): string => (v === null ? DASH : formatCompact(v))
/** Why the success rate is a dash, said where the dash is. */
const why = computed(() => (errorsReasonKey(props.errors) ? t(errorsReasonKey(props.errors)) : undefined))
const failedText = computed(() => (props.provider?.failed_attempts == null ? DASH : formatNumber(props.provider.failed_attempts)))
const success = computed(() => successText(props.provider?.success_rate, props.errors))

const COLUMNS = computed<Array<{ key: 'avg' | PercentileKey; label: string }>>(() => [
  { key: 'avg', label: t('dash.south.avg') },
  { key: 'p50', label: 'P50' },
  { key: 'p75', label: 'P75' },
  { key: 'p90', label: 'P90' },
  { key: 'p95', label: 'P95' },
  { key: 'p99', label: 'P99' }
])
const distRows = computed<Array<{ key: string; label: string; dist: Dist; show: (v: number | null) => string }>>(() => {
  const p = props.provider
  if (!p) return []
  return [
    { key: 'ttft', label: 'TTFT', dist: p.ttft, show: msText },
    { key: 'tpot', label: 'TPOT', dist: p.tpot, show: tpotMs },
    { key: 'rate', label: t('dash.south.rateTokens'), dist: p.output_rate, show: rateText },
    { key: 'duration', label: t('dash.south.duration'), dist: p.duration, show: msText }
  ]
})
const LEGEND = computed<Array<{ tone: BarTone; label: string }>>(() => [
  { tone: 'ok', label: t('dash.south.legendOk') },
  { tone: 'slow', label: t('dash.south.legendSlow') },
  { tone: 'bad', label: t('dash.south.legendBad') },
  { tone: 'fault', label: t('dash.south.legendFault') },
  { tone: 'nosample', label: t('dash.south.legendNoSample') },
  { tone: 'none', label: t('dash.south.legendNone') }
])

const detail = reactive(loaded<ProviderDetail>())
/** The server does not know the account (404): there is nothing to retry, and the trends are a dash. */
const unknown = ref(false)
const loadDetail = (): Promise<void> => {
  const p = props.provider
  if (!p) return Promise.resolve()
  unknown.value = false
  return runPanel(
    detail,
    async (s) => {
      try {
        return await getProviderDetail(p.account_id, { ...gatexWindow(props.range), model: props.model, granularity: props.granularity }, s)
      } catch (e) {
        // (http.ts rejects with the server's error: its `status`)
        if ((e as { status?: number } | null)?.status === 404) unknown.value = true
        throw e
      }
    },
    t('house.list.loadFailed')
  )
}
watch(
  () => [props.provider?.account_id, props.model, props.range, props.granularity],
  () => {
    if (props.provider) void loadDetail()
    else {
      detail.controller?.abort()
      detail.data = null
      detail.error = ''
      unknown.value = false
    }
  },
  { immediate: true }
)
onBeforeUnmount(() => detail.controller?.abort())

const label = (start: string): string => start.slice(5)
const charts = computed(() => {
  const trend = detail.data?.trend ?? []
  const line = (key: string, name: string, pick: (p: (typeof trend)[number]) => number | null, extra: Partial<ChartSeries> = {}): ChartSeries => ({ key, label: name, points: trend.map((p) => ({ label: label(p.start), value: pick(p) as number })), ...extra })
  const out: Array<{ key: string; title: string; series: ChartSeries[]; format: (n: number) => string }> = [
    { key: 'ttft', title: 'TTFT', series: [line('p50', 'P50', (p) => p.ttft_p50), line('p90', 'P90', (p) => p.ttft_p90, { colour: 2 })], format: msText },
    { key: 'rate', title: t('dash.south.rate'), series: [line('p50', 'P50', (p) => p.output_rate_p50), line('p90', 'P90', (p) => p.output_rate_p90, { colour: 2 })], format: rateText },
    { key: 'duration', title: t('dash.south.duration'), series: [line('avg', t('dash.south.avg'), (p) => p.duration_avg)], format: msText },
    {
      key: 'errors',
      title: t('dash.south.requestsErrors'),
      // Errors are null while they are unavailable: no line then (never a flat zero that would read as "no errors").
      series: [line('requests', t('dash.south.requests'), (p) => p.requests), ...(trend.some((p) => p.errors !== null) ? [line('errors', t('dash.south.errors'), (p) => p.errors, { colour: 3 })] : [])],
      format: formatNumber
    }
  ]
  return out
})
</script>

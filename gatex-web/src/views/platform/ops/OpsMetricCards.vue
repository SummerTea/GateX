<template>
  <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3" data-test="ops-cards">
    <OpsTile :title="t('ops.card.requests')" data-test="ops-card-requests">
      <template #action><slot name="requests" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <dl v-else class="space-y-1.5 text-body">
        <Row :label="t('ops.card.requestCount')" :value="formatNumber(num(o.request_count_total))" test="requests" />
        <Row :label="t('ops.card.tokens')" :value="formatNumber(num(o.token_consumed))" test="tokens" />
        <Row :label="t('ops.card.avgQps')" :value="orDash(o.qps?.avg, 1)" test="avg-qps" />
        <Row :label="t('ops.card.avgTps')" :value="orDash(o.tps?.avg, 1)" test="avg-tps" />
      </dl>
    </OpsTile>

    <OpsTile :title="t('ops.card.sla')" data-test="ops-card-sla">
      <template #action><slot name="sla" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <template v-else>
        <p :class="['text-[32px] font-semibold leading-10 tabular-nums', toneClass(slaState)]" :data-level="slaState" data-test="ops-sla">{{ slaPercent === null ? '-' : `${slaPercent.toFixed(3)}%` }}</p>
        <div class="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
          <div :class="['h-full', barClass(slaState)]" :style="{ width: `${Math.min(100, Math.max((slaPercent ?? 0) - 90, 0) * 10)}%` }"></div>
        </div>
        <dl class="mt-3 text-body"><Row :label="t('ops.card.exceptions')" :value="formatNumber(Math.max(0, num(o.request_count_sla) - num(o.success_count)))" test="exceptions" :tone="exceptionsTone" /></dl>
      </template>
    </OpsTile>

    <OpsTile :title="t('ops.card.requestErrors')" data-test="ops-card-errors">
      <template #action><slot name="errors" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <template v-else>
        <p :class="['text-[32px] font-semibold leading-10 tabular-nums', toneClass(errorState)]" :data-level="errorState" data-test="ops-error-rate">{{ errorRate === null ? '-' : `${errorRate.toFixed(2)}%` }}</p>
        <dl class="mt-3 space-y-1.5 text-body">
          <Row :label="t('ops.card.errorCount')" :value="formatNumber(num(o.error_count_sla))" test="error-count" />
          <Row :label="t('ops.card.businessLimited')" :value="formatNumber(num(o.business_limited_count))" test="business-limited" />
        </dl>
      </template>
    </OpsTile>

    <OpsTile :title="t('ops.card.duration')" data-test="ops-card-duration">
      <template #action><slot name="duration" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <template v-else><Percentiles :p="o.duration" test="duration" /></template>
    </OpsTile>

    <OpsTile :title="t('ops.card.ttft')" data-test="ops-card-ttft">
      <template #action><slot name="ttft" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <template v-else>
        <Percentiles :p="o.ttft" test="ttft" :level="(v) => maxLevel(v, thresholds?.ttft_p99_ms_max)" />
        <!-- The speed of one request's output (not the system's throughput) belongs with how fast a request starts to answer. -->
        <p class="mt-2 text-body text-fg-muted" data-test="ops-card-output-tps" :title="outputTitle">
          {{ t('ops.card.outputTps') }}
          <span class="font-medium tabular-nums text-fg" data-test="ops-output-p50">{{ orDash(o.output_tps?.p50, 1) }}</span>
          <span class="text-caption">tok/s · P50</span>
          <span class="ml-1 text-caption" data-test="ops-output-samples">{{ o.output_tps ? t('ops.card.samples', { n: formatNumber(o.output_tps.sample_count) }) : t('ops.card.noSamples') }}</span>
        </p>
      </template>
    </OpsTile>

    <OpsTile :title="t('ops.card.upstreamErrors')" data-test="ops-card-upstream">
      <template #action><slot name="upstream" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <template v-else>
        <p :class="['text-[32px] font-semibold leading-10 tabular-nums', toneClass(upstreamState)]" :data-level="upstreamState" data-test="ops-upstream-rate">{{ upstreamRate === null ? '-' : `${upstreamRate.toFixed(2)}%` }}</p>
        <dl class="mt-3 space-y-1.5 text-body">
          <Row :label="t('ops.card.errorCountExcl')" :value="formatNumber(num(o.upstream_error_count_excl_429_529))" test="upstream-count" />
          <Row :label="t('ops.card.limited')" :value="formatNumber(num(o.upstream_429_count) + num(o.upstream_529_count))" test="limited-count" />
        </dl>
      </template>
    </OpsTile>
  </div>
</template>

<script setup lang="ts">
import { computed, defineComponent, h, type PropType } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OpsMetricThresholds, OpsOverview, OpsPercentiles } from '@/api/ops'
import { GxSkeleton } from '@/components/base'
import { formatNumber } from '@/components/house'
import { maxLevel, slaLevel, type ThresholdLevel } from './diagnosis'
import { num, orDash } from './loaded'
import OpsTile from './OpsTile.vue'

/**
 * The six tiles of the overview, in upstream's order: requests, SLA, request errors; request duration, first-token
 * latency, upstream errors. The headline of each is large and takes the colour of its state: the SLA, the
 * first-token latency and the two error rates turn amber and red against the thresholds of
 * GET /ops/settings/metric-thresholds (none known = never coloured; a figure without a threshold is plain). Each
 * tile has a slot in its corner for the way to the requests behind it. The speed of one request's output is a line
 * of the first-token tile.
 */
const props = defineProps<{ overview: OpsOverview | null; thresholds: OpsMetricThresholds | null }>()
const { t } = useI18n()

const o = computed<OpsOverview>(() => props.overview ?? { request_count_total: 0, success_count: 0, error_count_total: 0 })

/** The SLA is a ratio of the requests that count; without any of them there is no SLA to show. */
const slaPercent = computed<number | null>(() => (typeof o.value.sla === 'number' && num(o.value.request_count_sla) > 0 ? o.value.sla * 100 : null))
const errorRate = computed<number | null>(() => (typeof o.value.error_rate === 'number' ? o.value.error_rate * 100 : null))
const upstreamRate = computed<number | null>(() => (typeof o.value.upstream_error_rate === 'number' ? o.value.upstream_error_rate * 100 : null))
const slaState = computed(() => slaLevel(slaPercent.value, props.thresholds))
const errorState = computed(() => maxLevel(errorRate.value, props.thresholds?.request_error_rate_percent_max))
const upstreamState = computed(() => maxLevel(upstreamRate.value, props.thresholds?.upstream_error_rate_percent_max))
const exceptionsTone = computed(() => (Math.max(0, num(o.value.request_count_sla) - num(o.value.success_count)) > 0 ? 'text-danger-500' : ''))

const toneClass = (l: ThresholdLevel): string => ({ normal: 'text-success-700', warning: 'text-warning-700', critical: 'text-danger-500' })[l]
const barClass = (l: ThresholdLevel): string => ({ normal: 'bg-success-500', warning: 'bg-warning-500', critical: 'bg-danger-500' })[l]

/** The rest of the output speed, for the hover on its line. */
const outputTitle = computed(() => {
  const s = o.value.output_tps
  return s ? `P5 ${orDash(s.p5, 1)} · P10 ${orDash(s.p10, 1)} · Avg ${orDash(s.avg, 1)}` : ''
})

/** A label and its figure on one line. */
const Row = defineComponent({
  props: { label: { type: String, required: true }, value: { type: String, required: true }, test: { type: String, default: '' }, tone: { type: String, default: '' } },
  setup: (p) => () =>
    h('div', { class: 'flex items-baseline justify-between gap-3' }, [
      h('dt', { class: 'text-fg-muted' }, p.label),
      h('dd', { class: ['font-medium tabular-nums', p.tone || 'text-fg'], 'data-test': p.test ? `ops-${p.test}` : undefined }, p.value)
    ])
})

/** P99 as the headline, the rest below; `level` colours a figure against its threshold. */
const Percentiles = defineComponent({
  props: { p: { type: Object as PropType<OpsPercentiles | undefined>, default: undefined }, test: { type: String, required: true }, level: { type: Function as PropType<(v: number | null | undefined) => ThresholdLevel>, default: undefined } },
  setup: (p) => () => {
    const tone = (v: number | null | undefined) => (p.level ? toneClass(p.level(v)) : 'text-fg')
    const cell = (key: keyof OpsPercentiles, label: string) =>
      h('div', { class: 'flex items-baseline gap-1' }, [
        h('span', { class: 'text-fg-muted' }, `${label}:`),
        h('span', { class: ['font-medium tabular-nums', tone(p.p?.[key])], 'data-test': `ops-${p.test}-${label.toLowerCase()}` }, orDash(p.p?.[key])),
        h('span', { class: 'text-caption text-fg-muted' }, 'ms')
      ])
    return h('div', [
      h('p', { class: ['text-[32px] font-semibold leading-10 tabular-nums', tone(p.p?.p99_ms)] }, [h('span', { 'data-test': `ops-${p.test}-p99` }, orDash(p.p?.p99_ms)), h('span', { class: 'ml-1 text-caption font-normal text-fg-muted' }, 'ms · P99')]),
      h('div', { class: 'mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-body' }, [cell('p95_ms', 'P95'), cell('p90_ms', 'P90'), cell('p50_ms', 'P50'), cell('avg_ms', 'Avg'), cell('max_ms', 'Max')])
    ])
  }
})
</script>

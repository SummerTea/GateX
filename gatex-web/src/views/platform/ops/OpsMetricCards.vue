<template>
  <!-- As many columns as the room allows, never fewer than 220px a tile and never more than three (six tiles fill three, two or one column whole): at any
       width a figure has the room to be whole. The 1px gaps show the grey behind them: the hairlines between the tiles. -->
  <div class="grid gap-px bg-border" style="grid-template-columns: repeat(auto-fit, minmax(max(220px, calc((100% - 2px) / 3)), 1fr))" data-test="ops-cards">
    <OpsTile :title="t('ops.card.requests')" data-test="ops-card-requests">
      <template #action><slot name="requests" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <template v-else>
        <p class="gx-kpi-value"><span class="sr-only">{{ t('ops.card.requestCount') }} </span><span data-test="ops-requests">{{ formatNumber(num(o.request_count_total)) }}</span></p>
        <dl class="mt-2 space-y-1 text-body">
          <Row :label="t('ops.card.tokens')" :value="formatCompact(num(o.token_consumed))" :title="formatNumber(num(o.token_consumed))" test="tokens" />
          <Row :label="t('ops.card.avgQps')" :value="rate(o.qps?.avg)" test="avg-qps" />
          <Row :label="t('ops.card.avgTps')" :value="rate(o.tps?.avg)" test="avg-tps" />
        </dl>
      </template>
    </OpsTile>

    <OpsTile :title="t('ops.card.sla')" data-test="ops-card-sla">
      <template #action><slot name="sla" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <template v-else>
        <p :class="['gx-kpi-value', toneClass(slaState)]" :data-level="slaState" data-test="ops-sla">{{ slaPercent === null ? '-' : `${slaPercent.toFixed(3)}%` }}</p>
        <div class="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
          <div :class="['h-full', barClass(slaState)]" :style="{ width: `${Math.min(100, Math.max((slaPercent ?? 0) - 90, 0) * 10)}%` }"></div>
        </div>
        <dl class="mt-2 text-body"><Row :label="t('ops.card.exceptions')" :value="formatNumber(Math.max(0, num(o.request_count_sla) - num(o.success_count)))" test="exceptions" /></dl>
      </template>
    </OpsTile>

    <OpsTile :title="t('ops.card.requestErrors')" data-test="ops-card-errors">
      <template #action><slot name="errors" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <template v-else>
        <p :class="['gx-kpi-value', toneClass(errorState)]" :data-level="errorState" data-test="ops-error-rate">{{ errorRate === null ? '-' : `${errorRate.toFixed(2)}%` }}</p>
        <dl class="mt-2 space-y-1 text-body">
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
        <Percentiles :p="o.ttft" test="ttft" :level="ttftLevel" />
        <!-- The speed of one request's output (not the system's throughput) belongs with how fast a request starts to answer. -->
        <div class="mt-2 border-t border-border pt-2 text-caption text-fg-muted" data-test="ops-card-output-tps">
          <p>
            {{ t('ops.card.outputTps') }}
            <span class="text-body font-medium tabular-nums text-fg" data-test="ops-output-p50">{{ orDash(o.output_tps?.p50, 1) }}</span>
            <span>tok/s · P50</span>
          </p>
          <p class="flex flex-wrap gap-x-2 tabular-nums" data-test="ops-output-spread">
            <span v-for="k in OUTPUT_KEYS" :key="k.key" class="whitespace-nowrap">{{ k.label }} <span :data-test="`ops-output-${k.key}`">{{ orDash(o.output_tps?.[k.key], 1) }}</span></span>
            <span class="whitespace-nowrap" data-test="ops-output-samples">{{ o.output_tps ? t('ops.card.samples', { n: formatNumber(o.output_tps.sample_count) }) : t('ops.card.noSamples') }}</span>
          </p>
        </div>
      </template>
    </OpsTile>

    <OpsTile :title="t('ops.card.upstreamErrors')" data-test="ops-card-upstream">
      <template #action><slot name="upstream" /></template>
      <GxSkeleton v-if="!overview" height="96px" />
      <template v-else>
        <p :class="['gx-kpi-value', toneClass(upstreamState)]" :data-level="upstreamState" data-test="ops-upstream-rate">{{ upstreamRate === null ? '-' : `${upstreamRate.toFixed(2)}%` }}</p>
        <dl class="mt-2 space-y-1 text-body">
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
import { formatCompact, formatNumber } from '@/components/house'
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
/**
 * The state of a figure against its threshold. No figure, or no threshold held by the server for it, is `none`:
 * plain text, never the green of "within the limit" (nothing was measured against anything).
 */
type TileLevel = ThresholdLevel | 'none'
const known = (v: unknown, limit: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && typeof limit === 'number' && Number.isFinite(limit)
const levelOf = (v: number | null | undefined, limit: number | null | undefined, level: ThresholdLevel): TileLevel => (known(v, limit) ? level : 'none')
const slaState = computed<TileLevel>(() => levelOf(slaPercent.value, props.thresholds?.sla_percent_min, slaLevel(slaPercent.value, props.thresholds)))
const errorState = computed<TileLevel>(() => levelOf(errorRate.value, props.thresholds?.request_error_rate_percent_max, maxLevel(errorRate.value, props.thresholds?.request_error_rate_percent_max)))
const upstreamState = computed<TileLevel>(() => levelOf(upstreamRate.value, props.thresholds?.upstream_error_rate_percent_max, maxLevel(upstreamRate.value, props.thresholds?.upstream_error_rate_percent_max)))
const ttftLevel = (v: number | null | undefined): TileLevel => levelOf(v, props.thresholds?.ttft_p99_ms_max, maxLevel(v, props.thresholds?.ttft_p99_ms_max))

/** Colour says "look here": a figure within its limit is plain text like one that has no limit (`data-level` still tells them apart). */
const toneClass = (l: TileLevel): string => ({ none: '', normal: '', warning: 'text-warning-700', critical: 'text-danger-500' })[l]
const barClass = (l: TileLevel): string => ({ none: 'bg-ink-400', normal: 'bg-brand-500', warning: 'bg-warning-500', critical: 'bg-danger-500' })[l]
/** A rate: one decimal below a thousand, compact from there (4K, not 4000.0); `-` when the server left it out. */
const rate = (v: number | null | undefined): string => (typeof v === 'number' && Number.isFinite(v) && v >= 1000 ? formatCompact(v) : orDash(v, 1))
/** A duration the server gives in ms: `850ms`, `9.1s`; `-` when it left it out. */
const ms = (v: number | null | undefined): string => (typeof v !== 'number' || !Number.isFinite(v) ? '-' : v >= 1000 ? `${(v / 1000).toFixed(1)}s` : `${Math.round(v)}ms`)

const OUTPUT_KEYS = [
  { key: 'p5', label: 'P5' },
  { key: 'p10', label: 'P10' },
  { key: 'avg', label: 'Avg' }
] as const

/** A label and its figure on one line. */
const Row = defineComponent({
  props: { label: { type: String, required: true }, value: { type: String, required: true }, test: { type: String, default: '' }, title: { type: String, default: undefined } },
  setup: (p) => () =>
    h('div', { class: 'flex flex-wrap items-baseline justify-between gap-x-3' }, [
      h('dt', { class: 'min-w-0 text-fg-muted' }, p.label),
      h('dd', { class: 'tabular-nums text-fg', title: p.title, 'data-test': p.test ? `ops-${p.test}` : undefined }, p.value)
    ])
})

/** P99 as the headline, the rest below; `level` colours a figure against its threshold. */
const Percentiles = defineComponent({
  props: { p: { type: Object as PropType<OpsPercentiles | undefined>, default: undefined }, test: { type: String, required: true }, level: { type: Function as PropType<(v: number | null | undefined) => TileLevel>, default: undefined } },
  setup: (p) => () => {
    const tone = (v: number | null | undefined) => (p.level ? toneClass(p.level(v)) : '')
    const cell = (key: keyof OpsPercentiles, label: string) =>
      h('div', { class: 'flex min-w-0 items-baseline justify-between gap-x-2' }, [
        h('dt', { class: 'text-fg-muted' }, label),
        h('dd', { class: ['tabular-nums', tone(p.p?.[key]) || 'text-fg'], 'data-test': `ops-${p.test}-${label.toLowerCase()}` }, ms(p.p?.[key]))
      ])
    return h('div', [
      h('p', { class: ['gx-kpi-value', tone(p.p?.p99_ms)] }, [h('span', { 'data-test': `ops-${p.test}-p99` }, ms(p.p?.p99_ms)), h('span', { class: 'ml-1.5 text-caption font-normal tracking-normal text-fg-muted' }, 'P99')]),
      h('dl', { class: 'mt-2 grid grid-cols-2 gap-x-5 gap-y-1 text-body' }, [cell('p95_ms', 'P95'), cell('p90_ms', 'P90'), cell('p50_ms', 'P50'), cell('avg_ms', 'Avg'), cell('max_ms', 'Max')])
    ])
  }
})
</script>

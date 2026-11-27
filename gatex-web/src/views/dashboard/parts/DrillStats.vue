<template>
  <section class="rounded-lg border border-border bg-surface p-4" data-test="drill-stats">
    <h3 class="mb-3 text-body font-semibold text-ink-900">{{ t('dash.drill.stats') }}</h3>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <template v-for="c in cards" :key="c.key">
        <!-- A source that failed says so once, in the place of its first card. -->
        <template v-if="c.state.error">
          <div v-if="c.first" :class="['min-w-0', c.source === 'tokens' ? 'sm:col-span-2 xl:col-span-4' : 'sm:col-span-2']">
            <PanelError :message="c.state.error" :data-test="`drill-${c.source}-error`" @retry="c.source === 'tokens' ? emit('retry-tokens') : emit('retry-latency')" />
          </div>
        </template>
        <div v-else-if="c.value === null" class="flex h-[74px] items-center rounded-lg border border-border bg-surface p-4"><GxSkeleton height="20px" width="60%" /></div>
        <GxStatCard v-else :title="c.title" :value="c.value" :help="c.help" :icon="iconOf(c.icon)" :icon-variant="c.variant" :data-test="`drill-card-${c.key}`" />
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LatencySummary } from '@/api/dashboardAdmin'
import { GxSkeleton, GxStatCard } from '@/components/base'
import { formatCompact, formatNumber } from '@/components/house'
import type { GxIconName } from '@/components/icons'
import { msText } from '../dashboardMetrics'
import type { PanelView } from '../panel'
import PanelError from '../PanelError.vue'
import type { DrillTotals } from '../useDrill'
import { iconOf } from './icon'

/**
 * 统计概览: eight figures of the window. Requests, tokens and the per-minute rates are summed from the trend (the rates
 * are those sums over the minutes they cover); the average response and the average first-token time are GateX's.
 */
const props = defineProps<{ tokens: PanelView<DrillTotals>; latency: PanelView<LatencySummary> }>()
const emit = defineEmits<{ (e: 'retry-tokens'): void; (e: 'retry-latency'): void }>()
const { t } = useI18n()

const perMinute = (v: number): string => (v >= 100 ? formatNumber(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2))
type Variant = 'brand' | 'success' | 'warning' | 'danger'
interface Card {
  key: string
  title: string
  help?: string
  icon: GxIconName
  variant: Variant
  source: 'tokens' | 'latency'
  state: { error: string }
  /** The first card of its source (where that source's error is shown). */
  first?: boolean
  /** Null while it is being read. */
  value: string | null
}
const cards = computed<Card[]>(() => {
  const d = props.tokens.data
  const l = props.latency.data
  const tok = (key: string, title: string, icon: GxIconName, variant: Variant, f: (x: DrillTotals) => string, help?: string): Card => ({ key, title, help, icon, variant, source: 'tokens', state: props.tokens, value: d ? f(d) : null })
  const lat = (key: string, title: string, icon: GxIconName, variant: Variant, f: (x: LatencySummary) => string): Card => ({ key, title, icon, variant, source: 'latency', state: props.latency, value: l ? f(l) : null })
  const list = [
    tok('requests', t('dash.drill.requests'), 'chartBar', 'brand', (x) => formatNumber(x.requests)),
    tok('input', t('dash.drill.input'), 'arrowDown', 'success', (x) => formatCompact(x.input), t('dash.drill.inputHelp')),
    tok('output', t('dash.drill.output'), 'arrowUp', 'warning', (x) => formatCompact(x.output)),
    tok('total', t('dash.drill.total'), 'grid', 'brand', (x) => formatCompact(x.total)),
    tok('rpm', t('dash.drill.rpm'), 'chartBar', 'brand', (x) => perMinute(x.rpm), t('dash.drill.rpmHelp')),
    tok('tpm', t('dash.drill.tpm'), 'grid', 'success', (x) => perMinute(x.tpm), t('dash.drill.tpmHelp')),
    lat('duration', t('dash.drill.duration'), 'clock', 'warning', (x) => msText(x.duration.avg_ms)),
    lat('ttft', t('dash.drill.ttft'), 'clock', 'brand', (x) => msText(x.ttft.avg_ms))
  ]
  return list.map((c, i) => ({ ...c, first: list.findIndex((x) => x.source === c.source) === i }))
})
</script>

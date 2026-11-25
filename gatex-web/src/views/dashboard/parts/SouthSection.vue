<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="dash-south">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h3 class="text-body font-medium text-fg">{{ t('dash.south.title') }}</h3>
      <div class="flex flex-wrap items-center gap-2">
        <GxSelect v-if="!fixedModel" id="dash-south-model" class="w-[220px]" :model-value="model" :options="options" :placeholder="t('team.dashboard.model')" :aria-label="t('team.dashboard.model')" :searchable="options.length > 8" data-test="dash-south-model" @update:model-value="(v) => (chosen = typeof v === 'string' ? v : '')" />
        <Segmented v-model="percentile" :options="percentileOptions" :label="t('dash.south.percentile')" data-test="dash-south-percentile" />
      </div>
    </div>

    <p v-if="tooLong" class="flex h-[120px] items-center justify-center text-body text-fg-muted" data-test="dash-south-toolong">{{ t('dash.south.tooLong', { days: SOUTH_MAX_DAYS }) }}</p>
    <GxSkeleton v-else-if="(state.loading && !state.data) || (!model && modelsLoading)" height="160px" />
    <PanelError v-else-if="state.error" :message="state.error" data-test="dash-south-error" @retry="load" />
    <p v-else-if="!model || !state.data || state.data.providers.length === 0" class="flex h-[120px] items-center justify-center text-body text-fg-muted" data-test="dash-south-empty">{{ t('dash.south.empty') }}</p>
    <template v-else>
      <p class="mb-3 flex flex-wrap items-center gap-x-3 text-body text-fg-muted tabular-nums" data-test="dash-south-availability">
        <span>{{ t('dash.south.availability') }}</span>
        <span class="font-semibold text-fg" :title="why" data-test="dash-south-availability-rate">{{ pctText(state.data.model_availability.rate, 2) }}</span>
        <span :title="why">{{ t('dash.south.recovered') }} <span class="font-medium text-fg" data-test="dash-south-recovered">{{ state.data.model_availability.recovered === null ? DASH : formatNumber(state.data.model_availability.recovered) }}</span></span>
      </p>
      <div class="overflow-x-auto rounded border border-border">
        <table class="w-full min-w-[1360px] text-caption" data-test="dash-south-table">
          <thead class="bg-surface-2 text-fg-muted">
            <tr>
              <th class="px-3 py-2 text-left font-medium">{{ t('dash.south.provider') }}</th>
              <th class="w-40 px-3 py-2 text-left font-medium">{{ t('dash.south.timeBar') }}</th>
              <th v-for="c in numeric" :key="c.key" class="whitespace-nowrap px-3 py-2 text-right font-medium">{{ c.label }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            <tr v-for="p in state.data.providers" :key="p.account_id" tabindex="0" class="cursor-pointer hover:bg-canvas-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500" data-test="south-row" @click="open = p" @keydown.enter.prevent="open = p" @keydown.space.prevent="open = p">
              <td class="max-w-[240px] px-3 py-2">
                <div class="flex min-w-0 items-center gap-1.5">
                  <span class="truncate font-medium text-fg" :title="p.name" data-test="south-name">{{ p.name }}</span>
                  <span class="shrink-0 text-fg-muted">{{ platformLabel(p.platform) }}</span>
                  <GxTag v-if="p.deleted" tone="neutral" data-test="south-deleted">{{ t('dash.south.deleted') }}</GxTag>
                </div>
                <div v-if="p.upstream_model && p.upstream_model !== model" class="truncate text-fg-muted" :title="p.upstream_model" data-test="south-upstream">→ {{ p.upstream_model }}<span v-if="p.other_upstream_models > 0"> +{{ p.other_upstream_models }}</span></div>
                <div v-else-if="p.other_upstream_models > 0" class="text-fg-muted" data-test="south-upstream">+{{ p.other_upstream_models }}</div>
              </td>
              <td class="px-3 py-2"><TimeBar :buckets="p.bar" /></td>
              <td v-for="c in numeric" :key="c.key" class="whitespace-nowrap px-3 py-2 text-right tabular-nums text-fg" :data-test="`south-${c.key}`">
                <template v-if="c.key === 'share'">
                  <span class="inline-flex items-center justify-end gap-2">
                    <span>{{ pctText(p.token_share) }}</span>
                    <span class="h-1.5 w-12 overflow-hidden rounded-full bg-border"><span class="block h-full bg-brand-500" :style="{ width: `${barWidth(p.token_share)}%` }" /></span>
                  </span>
                </template>
                <span v-else :title="c.key === 'success' ? why : undefined">{{ c.cell(p) }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <ProviderDrawer :provider="open" :model="model" :range="range" :granularity="granularity" :errors="state.data?.errors ?? null" @close="open = null" />
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { getModelProviders, type ModelProviders, type PercentileKey, type ProviderStat } from '@/api/dashboardAdmin'
import { platformLabel } from '@/api/limits'
import { GxSelect, GxSkeleton, GxTag } from '@/components/base'
import { formatCompact, formatMoney, formatNumber, Segmented } from '@/components/house'
import { loaded } from '@/views/platform/ops/loaded'
import { DASH } from '../dashboardMetrics'
import { gatexWindow, type DashRange, type Granularity } from '../dashboardRange'
import { runPanel } from '../panel'
import PanelError from '../PanelError.vue'
import { barWidth, durationText, errorsReasonKey, outputRateText, PERCENTILES, pctText, SOUTH_MAX_DAYS, southTooLong, topModel, tpotText, ttftText } from '../southMetrics'
import ProviderDrawer from './ProviderDrawer.vue'
import TimeBar from './TimeBar.vue'

/**
 * 南向 Provider 分布: for one model, the upstream accounts that served it and how each did: requests, success rate,
 * tokens and their share, cache hits, ISL / OSL, TTFT / TPOT / output rate / request time (at the chosen percentile:
 * the answer holds them all, so the switch reads nothing), the time bar and the cost. A row opens the account's
 * drawer. The model is chosen here (the most tokens of the window's model split to begin with), or fixed by the page
 * (`fixedModel`: the model drill-down). It follows the window and the granularity, and is read again with `refreshToken`.
 */
const props = defineProps<{
  range: DashRange
  granularity: Granularity
  refreshToken: number
  /** The models of the window, most tokens first (the choices and the default). */
  models?: Array<{ model: string; total_tokens: number }> | null
  modelsLoading?: boolean
  /** The page's model: nothing to choose. */
  fixedModel?: string
}>()
const { t } = useI18n()

const chosen = ref('')
const percentile = ref<PercentileKey>('p50')
const open = ref<ProviderStat | null>(null)
const options = computed(() => (props.models ?? []).map((m) => ({ value: m.model, label: m.model })))
/** The model on show: the page's, else the one picked (while the window still has it), else the one with the most tokens. */
const model = computed(() => props.fixedModel || ((props.models ?? []).some((m) => m.model === chosen.value) ? chosen.value : topModel(props.models)))

const tooLong = computed(() => southTooLong(props.range))
const state = reactive(loaded<ModelProviders>())
const load = (): Promise<void> => {
  const m = model.value
  open.value = null
  // A window the server refuses (more than 31 days) is not asked: the block says so instead.
  if (!m || tooLong.value) {
    state.controller?.abort()
    state.loading = !tooLong.value && !!props.modelsLoading
    state.error = ''
    state.data = null
    return Promise.resolve()
  }
  return runPanel(state, (s) => getModelProviders({ ...gatexWindow(props.range), model: m, granularity: props.granularity }, s), t('house.list.loadFailed'))
}
watch(() => [model.value, props.range, props.granularity, props.refreshToken, tooLong.value], () => void load(), { immediate: true })
// Without a model (the split is still being read, or failed) the block waits for the split, and shows nothing once it is over.
watch(
  () => props.modelsLoading,
  (l) => {
    if (!model.value) state.loading = !!l
  }
)
onBeforeUnmount(() => state.controller?.abort())

const why = computed(() => (errorsReasonKey(state.data?.errors) ? t(errorsReasonKey(state.data?.errors)) : undefined))
const percentileOptions = PERCENTILES.map((k) => ({ value: k, label: k.toUpperCase() }))

const numeric = computed<Array<{ key: string; label: string; cell: (p: ProviderStat) => string }>>(() => {
  const k = percentile.value
  const c = (v: number | null): string => (v === null ? DASH : formatCompact(v))
  return [
    { key: 'requests', label: t('dash.south.requests'), cell: (p) => formatNumber(p.requests) },
    { key: 'success', label: t('dash.south.successRate'), cell: (p) => pctText(p.success_rate) },
    { key: 'input', label: t('dash.south.input'), cell: (p) => formatCompact(p.prompt_tokens) },
    { key: 'output', label: t('dash.south.output'), cell: (p) => formatCompact(p.output_tokens) },
    { key: 'total', label: t('dash.south.total'), cell: (p) => formatCompact(p.total_tokens) },
    { key: 'share', label: t('dash.south.share'), cell: (p) => pctText(p.token_share) },
    { key: 'cache', label: t('dash.south.cacheHit'), cell: (p) => pctText(p.cache_hit_rate) },
    { key: 'islosl', label: 'ISL / OSL', cell: (p) => `${c(p.isl)} / ${c(p.osl)}` },
    { key: 'ttft', label: 'TTFT', cell: (p) => ttftText(p, k) },
    { key: 'tpot', label: 'TPOT', cell: (p) => tpotText(p, k) },
    { key: 'rate', label: t('dash.south.rate'), cell: (p) => outputRateText(p, k) },
    { key: 'duration', label: t('dash.south.duration'), cell: (p) => durationText(p, k) },
    { key: 'cost', label: t('dash.south.cost'), cell: (p) => formatMoney(p.actual_cost) }
  ]
})
</script>

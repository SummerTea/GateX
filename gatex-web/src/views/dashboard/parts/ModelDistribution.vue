<template>
  <section class="gx-card min-w-0 p-4" data-test="dash-models">
    <CardHeader :title="t('dash.models.title')" :subtitle="t('dash.models.subtitle')">
      <template v-if="options" #action>
        <div class="w-52 max-w-full">
          <GxSelect id="dash-model" :model-value="selected" :options="modelOptions" :placeholder="t('team.dashboard.model')" :aria-label="t('team.dashboard.model')" clearable data-test="dash-model-filter" @update:model-value="(v) => emit('update:selected', typeof v === 'string' ? v : '')" />
        </div>
      </template>
    </CardHeader>
    <GxSkeleton v-if="state.loading && !state.data" height="260px" />
    <PanelError v-else-if="state.error" :message="state.error" data-test="dash-models-error" @retry="emit('retry')" />
    <div v-else-if="rows.length === 0" class="flex min-h-[260px] flex-col items-center justify-center gap-2 text-body text-ink-500" data-test="dash-models-empty"><GxEmptyImage />{{ t('chart.noData') }}</div>
    <!-- AIStack: a 220px ring and the table beside it -->
    <!-- side by side when the card is wide (one column, or the widest screens); stacked in a narrow third -->
    <div v-else class="grid min-h-[260px] items-center gap-4 lg:grid-cols-[220px_minmax(0,1fr)] xl:grid-cols-1 2xl:grid-cols-[220px_minmax(0,1fr)]">
      <div class="justify-self-center lg:justify-self-start xl:justify-self-center 2xl:justify-self-start">
        <DonutChart :slices="slices" :size="220" :legend="false" :aria-label="t('dash.models.title')" />
      </div>
      <div class="max-h-[240px] min-w-0 overflow-y-auto overflow-x-hidden">
      <table class="w-full table-fixed text-xs" data-test="dash-models-table">
        <thead class="text-ink-500">
          <tr>
            <th class="pb-2 text-left font-medium">{{ t('team.dashboard.model') }}</th>
            <th class="w-16 whitespace-nowrap pb-2 text-right font-medium">{{ t('team.usage.requests') }}</th>
            <th class="w-16 whitespace-nowrap pb-2 text-right font-medium">Token</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, i) in rows" :key="r.model" class="border-t border-border">
            <td class="py-2">
              <span class="flex min-w-0 items-center gap-2">
                <span :class="['h-2.5 w-2.5 shrink-0 rounded-full', SERIES_CLASSES[i % SERIES_CLASSES.length].bg]" aria-hidden="true"></span>
                <button type="button" class="min-w-0 truncate text-left font-medium text-brand-600 hover:text-brand-700" :title="r.model" data-test="dash-model-link" @click="emit('open', r.model)">{{ r.model }}</button>
              </span>
            </td>
            <td class="py-2 text-right tabular-nums text-ink-500">{{ formatNumber(r.requests) }}</td>
            <td class="py-2 text-right tabular-nums text-ink-500">{{ formatCompact(r.total_tokens) }}</td>
          </tr>
        </tbody>
      </table>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { PlatformModelStat } from '@/api/adminDashboard'
import { GxEmptyImage, GxSelect, GxSkeleton } from '@/components/base'
import { DonutChart } from '@/components/charts'
import { SERIES_CLASSES } from '@/components/charts/scale'
import { CardHeader, formatCompact, formatNumber } from '@/components/house'
import type { PanelView } from '../panel'
import PanelError from '../PanelError.vue'

/**
 * 模型分布: the share of each model in the window's tokens (top ten), a ring and a table; a model's name opens its
 * page. The filter narrows the page to one model: upstream's model split does not read it, so it is applied here.
 */
const props = defineProps<{ state: PanelView<PlatformModelStat[]>; selected: string; /** Every model of the window, for the filter; null hides the filter (a page already about one model). */ options?: string[] | null }>()
const emit = defineEmits<{ (e: 'update:selected', model: string): void; (e: 'retry'): void; (e: 'open', model: string): void }>()
const { t } = useI18n()

const TOP = 10
const rows = computed(() =>
  (props.state.data ?? [])
    .filter((m) => m.total_tokens > 0 && (!props.selected || m.model === props.selected))
    .sort((a, b) => b.total_tokens - a.total_tokens)
    .slice(0, TOP)
)
const slices = computed(() => rows.value.map((m) => ({ label: m.model, value: m.total_tokens })))
// The chosen model stays an option even when the window has none of it (an address can carry any).
const modelOptions = computed(() => [...new Set([...(props.options ?? []), ...(props.selected ? [props.selected] : [])])].sort().map((m) => ({ value: m, label: m })))
</script>

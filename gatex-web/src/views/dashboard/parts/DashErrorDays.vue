<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="dash-error-days">
    <h3 class="mb-3 text-body font-semibold text-ink-900">{{ t('ops.errorDist') }}</h3>
    <GxSkeleton v-if="state.loading && !state.data" height="160px" />
    <PanelError v-else-if="state.error" :message="state.error" data-test="dash-error-days-error" @retry="emit('retry')" />
    <!-- No trustworthy error log for the window (ops monitoring off, or older than the log is kept): a dash, never "no errors". -->
    <p v-else-if="state.data && !state.data.errors.available" class="flex h-[160px] items-center justify-center text-body text-fg-muted" :title="why" data-test="dash-error-days-unavailable">{{ DASH }}</p>
    <p v-else-if="!columns.some((c) => c.total > 0)" class="flex h-[160px] items-center justify-center text-body text-fg-muted" data-test="dash-error-days-empty">{{ t('ops.noErrors') }}</p>
    <template v-else>
      <div class="flex flex-wrap gap-x-3 gap-y-1 pb-2 text-caption text-fg-muted" data-test="dash-error-days-legend">
        <span v-for="(code, i) in codes" :key="code" class="inline-flex items-center gap-1.5">
          <span class="h-2 w-2 rounded-full" :class="SERIES_CLASSES[colourOf(code, i)].bg" />{{ code === 'other' ? t('ops.errorCategory.other') : code }}
        </span>
      </div>
      <div class="flex h-[140px] items-end gap-1" role="img" :aria-label="summary" data-test="dash-error-chart">
        <div v-for="col in columns" :key="col.day" class="flex h-full min-w-0 flex-1 flex-col-reverse" :title="titleOf(col)" data-test="dash-error-day">
          <div class="flex flex-col-reverse overflow-hidden rounded-t" :style="{ height: `${(col.total / peak) * 100}%` }">
            <span v-for="(p, i) in col.parts" :key="p.code" :class="SERIES_CLASSES[colourOf(p.code, i)].bg" :style="{ height: `${col.total ? (p.count / col.total) * 100 : 0}%` }" />
          </div>
        </div>
      </div>
      <div class="mt-1 flex gap-1 text-caption text-fg-muted tabular-nums">
        <span v-for="(col, i) in columns" :key="col.day" class="min-w-0 flex-1 truncate text-center">{{ i % every === 0 ? col.day.slice(5) : '' }}</span>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ErrorDays } from '@/api/dashboardAdmin'
import { GxSkeleton } from '@/components/base'
import { SERIES_CLASSES } from '@/components/charts/scale'
import { formatNumber } from '@/components/house'
import { DASH } from '../dashboardMetrics'
import PanelError from '../PanelError.vue'
import type { PanelView } from '../panel'
import { errorsReasonKey } from '../southMetrics'

interface Column {
  day: string
  total: number
  /** The count of each code of the legend, in its order; `other` last. */
  parts: Array<{ code: string; count: number }>
}

/** 错误分布: the request errors of the window, a column a day, split by status code (the server names the most frequent codes and sums the rest as 其他). */
const props = defineProps<{ state: PanelView<ErrorDays> }>()
const emit = defineEmits<{ (e: 'retry'): void }>()
const { t } = useI18n()

const hasOther = computed(() => (props.state.data?.days ?? []).some((d) => d.other > 0))
const codes = computed<string[]>(() => [...(props.state.data?.codes ?? []).map(String), ...(hasOther.value ? ['other'] : [])])
const columns = computed<Column[]>(() =>
  (props.state.data?.days ?? []).map((d) => ({
    day: d.day,
    total: d.total,
    parts: [...(props.state.data?.codes ?? []).map((c, i) => ({ code: String(c), count: d.counts[i] ?? 0 })), ...(hasOther.value ? [{ code: 'other', count: d.other }] : [])]
  }))
)
const peak = computed(() => Math.max(1, ...columns.value.map((c) => c.total)))
/** A label every so often when there are many days. */
const every = computed(() => Math.max(1, Math.ceil(columns.value.length / 8)))
/** `other` is the grey of the palette; a status code its place in the legend. */
const colourOf = (code: string, i: number): number => (code === 'other' ? 8 : i)
const why = computed(() => (errorsReasonKey(props.state.data?.errors) ? t(errorsReasonKey(props.state.data?.errors)) : undefined))
const linesOf = (col: Column): string[] => [col.day, ...col.parts.filter((p) => p.count > 0).map((p) => `${p.code === 'other' ? t('ops.errorCategory.other') : p.code}: ${formatNumber(p.count)}`)]
const titleOf = (col: Column): string => linesOf(col).join('\n')
/** What the columns say, for a reader that does not see them: the title, then each day with errors and its codes. */
const summary = computed(() => [t('ops.errorDist'), ...columns.value.filter((c) => c.total > 0).map((c) => linesOf(c).join(' '))].join('; '))
</script>

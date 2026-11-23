<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4" :data-test="testId">
    <h3 class="mb-3 text-body font-medium text-fg">{{ title }}</h3>
    <GxSkeleton v-if="state.loading && !state.data" height="180px" />
    <PanelError v-else-if="state.error" :message="state.error" :data-test="`${testId}-error`" @retry="emit('retry')" />
    <p v-else-if="rows.length === 0" class="flex h-[160px] items-center justify-center text-body text-fg-muted" :data-test="`${testId}-empty`">{{ t('chart.noData') }}</p>
    <div v-else class="flex flex-wrap items-center gap-4">
      <DonutChart :slices="slices" :size="150" :legend="false" :aria-label="title" class="shrink-0" />
      <table class="min-w-0 flex-1 text-caption" :data-test="`${testId}-table`">
        <thead class="text-fg-muted">
          <tr>
            <th class="pb-2 text-left font-medium">{{ nameHeader }}</th>
            <th class="pb-2 text-right font-medium">{{ t('team.usage.requests') }}</th>
            <th class="pb-2 text-right font-medium">Token</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, i) in rows" :key="r.key" class="border-t border-border" data-test="dist-row">
            <td class="max-w-[200px] py-1.5">
              <span class="flex min-w-0 items-center gap-2">
                <span :class="['h-2.5 w-2.5 shrink-0 rounded-full', SERIES_CLASSES[i % SERIES_CLASSES.length].bg]" aria-hidden="true"></span>
                <span class="truncate text-fg" :title="r.name">{{ r.name }}</span>
              </span>
            </td>
            <td class="py-1.5 text-right tabular-nums text-fg-muted">{{ formatNumber(r.requests) }}</td>
            <td class="py-1.5 text-right tabular-nums text-fg-muted">{{ formatCompact(r.tokens) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="note && !state.loading" class="mt-3 text-caption text-fg-muted" data-test="dist-note">{{ note }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxSkeleton } from '@/components/base'
import { DonutChart } from '@/components/charts'
import { SERIES_CLASSES } from '@/components/charts/scale'
import { formatCompact, formatNumber } from '@/components/house'
import type { DistRow } from '../dashboardMetrics'
import type { PanelView } from '../panel'
import PanelError from '../PanelError.vue'

/** 分布卡: a ring of the shares of tokens and a table of requests and tokens, for models, plans or API keys. */
const props = defineProps<{ state: PanelView<DistRow[]>; title: string; nameHeader: string; testId: string; /** What the card does not count (said only when it matters). */ note?: string }>()
const emit = defineEmits<{ (e: 'retry'): void }>()
const { t } = useI18n()

const rows = computed(() => (props.state.data ?? []).filter((r) => r.tokens > 0 || r.requests > 0))
const slices = computed(() => rows.value.map((r) => ({ label: r.name, value: r.tokens })))
</script>

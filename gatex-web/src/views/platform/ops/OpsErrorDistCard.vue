<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="ops-error-dist">
    <div class="mb-3 flex items-center justify-between gap-2">
      <h3 class="text-body font-semibold text-ink-900">{{ t('ops.errorDist') }}</h3>
      <GxButton size="sm" data-test="ops-all-errors" @click="emit('open', null)">{{ t('ops.allErrors') }}</GxButton>
    </div>
    <p v-if="stale" class="mb-2 text-caption text-warning-700" data-test="ops-stale-dist">{{ stale }}</p>
    <GxSkeleton v-if="loading && !dist" height="120px" />
    <PanelError v-else-if="error && !dist" :message="error" data-test="ops-dist-error" @retry="emit('retry')" />
    <template v-else>
      <DonutChart v-if="slices.length" :slices="slices" selectable :aria-label="t('ops.errorDist')" :format-value="formatNumber" @select="(i) => emit('open', cats[i].codes)" />
      <p v-else class="py-6 text-center text-body text-fg-muted" data-test="ops-dist-empty">{{ t('ops.noErrors') }}</p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OpsErrorDistribution } from '@/api/ops'
import { GxButton, GxSkeleton } from '@/components/base'
import { DonutChart } from '@/components/charts'
import { formatNumber } from '@/components/house'
import PanelError from '@/views/dashboard/PanelError.vue'
import { categorise } from './errorCategories'

/**
 * 错误分布: the errors of the window that count against the SLA, as upstream / client / system / other. A
 * category opens the error list at the status codes behind it; 全部错误请求 opens it unfiltered.
 */
const props = defineProps<{ dist: OpsErrorDistribution | null; loading: boolean; error: string; stale: string }>()
const emit = defineEmits<{ (e: 'open', codes: number[] | null): void; (e: 'retry'): void }>()
const { t } = useI18n()

const cats = computed(() => categorise(props.dist))
/** Each category keeps its colour whichever others are present: upstream orange, client blue, system red, other grey. */
const CATEGORY_COLOUR: Record<string, number> = { upstream: 2, client: 0, system: 3, other: 8 }
const slices = computed(() => cats.value.map((c) => ({ label: t(`ops.errorCategory.${c.category}`), value: c.count, colour: CATEGORY_COLOUR[c.category] })))
</script>

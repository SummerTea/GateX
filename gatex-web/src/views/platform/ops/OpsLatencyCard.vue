<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="ops-latency">
    <h3 class="mb-3 text-body font-semibold text-ink-900">{{ t('ops.latency') }}</h3>
    <p v-if="stale" class="mb-2 text-caption text-warning-700" data-test="ops-stale-latency">{{ stale }}</p>
    <GxSkeleton v-if="loading && !latency" height="140px" />
    <PanelError v-else-if="error && !latency" :message="error" data-test="ops-latency-error" @retry="emit('retry')" />
    <BarChart v-else :items="bars" wrap-labels :aria-label="t('ops.latency')" :format-value="formatNumber" />
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OpsLatencyHistogram } from '@/api/ops'
import { GxSkeleton } from '@/components/base'
import { BarChart } from '@/components/charts'
import { formatNumber } from '@/components/house'
import PanelError from '@/views/dashboard/PanelError.vue'
import { latencyLabel } from './latency'
import { num } from './loaded'

/** 延迟分布: the requests of the window by how long they took (the server's buckets). */
const props = defineProps<{ latency: OpsLatencyHistogram | null; loading: boolean; error: string; stale: string }>()
const emit = defineEmits<{ (e: 'retry'): void }>()
const { t } = useI18n()

const bars = computed(() => (props.latency?.buckets ?? []).map((b) => ({ label: latencyLabel(String(b.range)), value: num(b.count) })))
</script>

<template>
  <OpsCard :title="t('ops.throughput')" data-test="ops-throughput">
    <template #action>
      <span v-if="stale" class="text-caption text-warning-700" data-test="ops-stale-throughput">{{ stale }}</span>
      <Segmented :model-value="window" :options="windowOptions" :label="t('ops.realtimeWindow')" data-test="ops-realtime-window" @update:model-value="(w) => emit('update:window', w)" />
    </template>
    <!-- A read that failed is told as that, never as "the monitor is off". -->
    <PanelError v-if="error && !realtime" :message="error" data-test="ops-realtime-error" @retry="emit('retry')" />
    <dl v-else class="grid grid-cols-3 gap-x-6 gap-y-3" data-test="ops-rates">
      <div class="col-span-3 sm:col-span-1">
        <dt class="text-caption text-fg-muted">{{ t('ops.current') }}</dt>
        <dd class="space-y-0.5">
          <p class="text-[22px] font-semibold leading-7 tabular-nums text-fg"><span data-test="ops-rate-qps">{{ show(qps?.current) }}</span> <span class="text-caption font-normal text-fg-muted">{{ t('ops.qps') }}</span></p>
          <p class="text-emphasis tabular-nums text-fg"><span data-test="ops-rate-tps">{{ show(tps?.current) }}</span> <span class="text-caption font-normal text-fg-muted">{{ t('ops.tps') }}</span></p>
        </dd>
      </div>
      <div>
        <dt class="text-caption text-fg-muted">{{ t('ops.peak') }}</dt>
        <dd class="space-y-0.5 tabular-nums text-fg">
          <p><span data-test="ops-rate-qpsPeak">{{ show(peakOf(qps)) }}</span> <span class="text-caption text-fg-muted">{{ t('ops.qps') }}</span></p>
          <p><span data-test="ops-rate-tpsPeak">{{ show(peakOf(tps)) }}</span> <span class="text-caption text-fg-muted">{{ t('ops.tps') }}</span></p>
        </dd>
      </div>
      <div>
        <dt class="text-caption text-fg-muted">{{ t('ops.average') }}</dt>
        <dd class="space-y-0.5 tabular-nums text-fg">
          <p><span data-test="ops-rate-qpsAvg">{{ show(qps?.avg) }}</span> <span class="text-caption text-fg-muted">{{ t('ops.qps') }}</span></p>
          <p><span data-test="ops-rate-tpsAvg">{{ show(tps?.avg) }}</span> <span class="text-caption text-fg-muted">{{ t('ops.tps') }}</span></p>
        </dd>
      </div>
    </dl>
    <p v-if="realtime && !realtime.enabled" class="mt-2 text-caption text-fg-muted" data-test="ops-realtime-off">{{ t('ops.realtimeOff') }}</p>
  </OpsCard>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OpsRate, OpsRealtime, OpsRealtimeWindow } from '@/api/ops'
import { formatNumber, Segmented } from '@/components/house'
import PanelError from '@/views/dashboard/PanelError.vue'
import { num } from './loaded'
import OpsCard from './OpsCard.vue'

/**
 * 实时吞吐: the current, peak and average QPS and TPS of a short window (1 / 5 / 30 minutes or an hour, never
 * longer than the window of the page), from the realtime read alone. While the realtime monitor is switched off
 * in the ops settings the server answers zeros and says so; that is shown (0, with the note). A read that failed
 * is an error (with a retry) while there is nothing to show, and a stale mark once there is.
 */
const props = defineProps<{
  realtime: OpsRealtime | null
  window: OpsRealtimeWindow
  windows: OpsRealtimeWindow[]
  /** Of the realtime read only: the other panels have their own. */
  stale: string
  error: string
}>()
const emit = defineEmits<{ (e: 'update:window', w: OpsRealtimeWindow): void; (e: 'retry'): void }>()
const { t } = useI18n()

const qps = computed<OpsRate | undefined>(() => props.realtime?.summary?.qps)
const tps = computed<OpsRate | undefined>(() => props.realtime?.summary?.tps)
const rate = (v: number): string => (v >= 100 ? formatNumber(v) : String(Number(v.toFixed(2))))
/** Nothing read yet: a dash. Read (even with no summary, as when the monitor is off): the figure, 0 for what is missing. */
const show = (v: unknown): string => (props.realtime ? rate(num(v)) : '-')
/**
 * The server's peak and current come from different statistics, so a peak below the current figure does happen
 * (observed: current 7.9, peak 7.8). The peak is never shown lower than what is happening now.
 */
const peakOf = (r: OpsRate | undefined): number | undefined => (props.realtime ? Math.max(num(r?.current), num(r?.peak)) : undefined)
const windowOptions = computed(() => props.windows.map((w) => ({ value: w, label: w })))
</script>

<template>
  <div class="flex w-full min-w-0 items-end" :class="[tall ? 'h-6' : 'h-4', dense ? 'gap-0' : 'gap-px']" role="img" :aria-label="summary" data-test="time-bar">
    <span v-for="b in buckets" :key="b.start" class="min-w-0 flex-1" :class="[TONE_CLASS[barTone(b)], tall ? 'h-6' : 'h-4', dense ? '' : 'rounded-[1px]']" :title="titleOf(b)" :data-tone="barTone(b)" data-test="time-bar-cell" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { BarBucket } from '@/api/dashboardAdmin'
import { formatNumber } from '@/components/house'
import { msText } from '../dashboardMetrics'
import { barTone, toneCounts, TONE_CLASS, type BarTone } from '../southMetrics'

/**
 * 时间条: a cell per bucket, green / amber / red by the first token, dark red where 20 % of the attempts failed, grey
 * without requests. The cells shrink to the width of the column (it never grows with the number of buckets), and
 * past about 72 of them lose their gaps.
 */
const props = defineProps<{ buckets: BarBucket[]; tall?: boolean }>()
const { t } = useI18n()

const DENSE_AFTER = 72
const dense = computed(() => props.buckets.length > DENSE_AFTER)

const NAMES: Array<[BarTone, string]> = [
  ['ok', 'dash.south.legendOk'],
  ['slow', 'dash.south.legendSlow'],
  ['bad', 'dash.south.legendBad'],
  ['fault', 'dash.south.legendFault'],
  ['nosample', 'dash.south.legendNoSample'],
  ['none', 'dash.south.legendNone']
]
/** `时间条：正常 ≤ 1s 12，偏慢 ≤ 3s 3，…`: the buckets of each colour. */
const summary = computed(() => {
  const n = toneCounts(props.buckets)
  return `${t('dash.south.timeBar')}: ${NAMES.filter(([tone]) => n[tone] > 0).map(([tone, key]) => `${t(key)} ${n[tone]}`).join(', ')}`
})

const titleOf = (b: BarBucket): string => {
  const lines = [b.start, `${t('dash.south.requests')} ${formatNumber(b.requests)}`]
  if (b.ttft_ms !== null) lines.push(`TTFT ${msText(b.ttft_ms)}`)
  if (b.errors !== null && b.errors > 0) lines.push(`${t('dash.south.errors')} ${formatNumber(b.errors)}`)
  return lines.join('\n')
}
</script>

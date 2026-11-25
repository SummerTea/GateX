<template>
  <div class="flex items-end gap-px" :class="tall ? 'h-6' : 'h-4'" role="img" :aria-label="t('dash.south.timeBar')" data-test="time-bar">
    <span v-for="b in buckets" :key="b.start" class="min-w-[2px] flex-1 rounded-[1px]" :class="[TONE[barTone(b)], tall ? 'h-6' : 'h-4']" :title="titleOf(b)" :data-tone="barTone(b)" data-test="time-bar-cell" />
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { BarBucket } from '@/api/dashboardAdmin'
import { formatNumber } from '@/components/house'
import { msText } from '../dashboardMetrics'
import { barTone, TONE_CLASS } from '../southMetrics'

/** 时间条: a cell per bucket, green / amber / red by the first token, dark red where 20 % of the attempts failed, grey without requests. */
defineProps<{ buckets: BarBucket[]; tall?: boolean }>()
const { t } = useI18n()

const TONE = TONE_CLASS
const titleOf = (b: BarBucket): string => {
  const lines = [b.start, `${t('dash.south.requests')} ${formatNumber(b.requests)}`]
  if (b.ttft_ms !== null) lines.push(`TTFT ${msText(b.ttft_ms)}`)
  if (b.errors !== null && b.errors > 0) lines.push(`${t('dash.south.errors')} ${formatNumber(b.errors)}`)
  return lines.join('\n')
}
</script>

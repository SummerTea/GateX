<template>
  <div class="flex shrink-0 flex-col items-center justify-center gap-1" data-test="ops-health">
    <GxSkeleton v-if="!overview" width="96px" height="96px" />
    <template v-else>
      <div class="relative flex items-center justify-center">
        <svg :width="SIZE" :height="SIZE" class="-rotate-90" role="img" :aria-label="`${t('ops.health.title')} ${scoreText}`">
          <circle :cx="SIZE / 2" :cy="SIZE / 2" :r="R" :stroke-width="STROKE" fill="none" class="stroke-border" />
          <circle :cx="SIZE / 2" :cy="SIZE / 2" :r="R" :stroke-width="STROKE" fill="none" stroke-linecap="round" :class="ring" :stroke-dasharray="C" :stroke-dashoffset="offset" data-test="ops-health-ring" />
        </svg>
        <span class="absolute text-[26px] font-semibold tabular-nums" :class="tone" data-test="ops-health-score">{{ scoreText }}</span>
      </div>
      <!-- The diagnosis is behind the info mark: what the rules of the health card say, never a list on the page. -->
      <div class="flex items-center">
        <span :class="['text-body font-medium', tone]" data-test="ops-health-status">{{ statusText }}</span>
        <GxTooltip v-if="items.length > 0" trigger="click" width-class="w-80" data-test="ops-diagnosis-info">
          <template #trigger>
            <button type="button" class="flex h-5 w-5 items-center justify-center rounded text-icon hover:text-brand-500" :aria-label="t('ops.health.diagnosis')" data-test="ops-diagnosis-open">
              <GxIcon name="questionCircle" size="16px" />
            </button>
          </template>
          <ul class="space-y-2 pr-4" data-test="ops-diagnosis">
            <li v-for="(d, i) in items" :key="i" class="space-y-0.5" data-test="ops-diagnosis-item">
              <p class="flex items-baseline gap-1.5 text-white">
                <span class="shrink-0 rounded bg-white/15 px-1 text-caption font-medium">{{ t(`ops.health.${d.type}`) }}</span>
                {{ t(`ops.diagnosis.${d.message}`, d.values ?? {}) }}
              </p>
              <p class="text-ink-300">{{ t(`ops.diagnosis.${d.impact}`) }}</p>
              <p v-if="d.action" class="text-ink-300">{{ t(`ops.diagnosis.${d.action}`) }}</p>
            </li>
          </ul>
        </GxTooltip>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OpsOverview } from '@/api/ops'
import { GxSkeleton, GxTooltip } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { diagnose, isIdle } from './diagnosis'

/**
 * 健康: the score of the window as a ring and its status; what the rules of upstream's health card say about
 * it (resources, latency, error rates, SLA; all pure functions of the overview) opens from the info mark.
 */
const props = defineProps<{ overview: OpsOverview | null }>()
const { t } = useI18n()

const SIZE = 112
const STROKE = 9
const R = (SIZE - STROKE) / 2
const C = 2 * Math.PI * R

const idle = computed(() => isIdle(props.overview))
const score = computed<number | null>(() => {
  const v = props.overview?.health_score
  return typeof v === 'number' && Number.isFinite(v) ? v : null
})
const scoreText = computed(() => (idle.value ? t('ops.health.idle') : score.value === null ? '-' : String(score.value)))
const offset = computed(() => (idle.value || score.value === null ? C : C - (Math.max(0, Math.min(100, score.value)) / 100) * C))
const level = computed<'idle' | 'good' | 'mid' | 'bad'>(() => (idle.value || score.value === null ? 'idle' : score.value >= 90 ? 'good' : score.value >= 60 ? 'mid' : 'bad'))
const ring = computed(() => ({ idle: 'stroke-border-strong', good: 'stroke-success-500', mid: 'stroke-warning-500', bad: 'stroke-danger-500' })[level.value])
const tone = computed(() => ({ idle: 'text-fg-muted', good: 'text-success-700', mid: 'text-warning-700', bad: 'text-danger-500' })[level.value])
const statusText = computed(() => (idle.value ? t('ops.health.idle') : score.value !== null && score.value >= 90 ? t('ops.health.healthy') : t('ops.health.risky')))
const items = computed(() => diagnose(props.overview))
</script>

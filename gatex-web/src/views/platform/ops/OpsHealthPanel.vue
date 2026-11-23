<template>
  <OpsCard :title="t('ops.health.title')" data-test="ops-health">
    <GxSkeleton v-if="!overview" height="120px" />
    <div v-else class="flex flex-wrap items-start gap-x-6 gap-y-4">
      <div class="flex shrink-0 flex-col items-center gap-1">
        <div class="relative flex items-center justify-center">
          <svg :width="SIZE" :height="SIZE" class="-rotate-90" role="img" :aria-label="`${t('ops.health.title')} ${scoreText}`">
            <circle :cx="SIZE / 2" :cy="SIZE / 2" :r="R" :stroke-width="STROKE" fill="none" class="stroke-border" />
            <circle :cx="SIZE / 2" :cy="SIZE / 2" :r="R" :stroke-width="STROKE" fill="none" stroke-linecap="round" :class="ring" :stroke-dasharray="C" :stroke-dashoffset="offset" data-test="ops-health-ring" />
          </svg>
          <span class="absolute text-[22px] font-semibold tabular-nums text-fg" data-test="ops-health-score">{{ scoreText }}</span>
        </div>
        <span :class="['text-caption font-medium', tone]" data-test="ops-health-status">{{ statusText }}</span>
      </div>

      <ul class="min-w-[200px] flex-1 space-y-2" data-test="ops-diagnosis">
        <li v-for="(d, i) in items" :key="i" class="flex gap-2 text-body" data-test="ops-diagnosis-item">
          <GxTag :tone="d.type === 'critical' ? 'danger' : d.type === 'warning' ? 'warning' : 'neutral'" class="mt-0.5 shrink-0">{{ t(`ops.health.${d.type}`) }}</GxTag>
          <div class="min-w-0">
            <p class="text-fg">{{ t(`ops.diagnosis.${d.message}`, d.values ?? {}) }}</p>
            <p class="text-caption text-fg-muted">{{ t(`ops.diagnosis.${d.impact}`) }}</p>
            <p v-if="d.action" class="text-caption text-brand-600">{{ t(`ops.diagnosis.${d.action}`) }}</p>
          </div>
        </li>
      </ul>
    </div>
  </OpsCard>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OpsOverview } from '@/api/ops'
import { GxSkeleton, GxTag } from '@/components/base'
import { diagnose, isIdle } from './diagnosis'
import OpsCard from './OpsCard.vue'

/**
 * 健康: the score of the window as a ring, and what the rules of upstream's health card say about it
 * (resources, latency, error rates, SLA; all pure functions of the overview).
 */
const props = defineProps<{ overview: OpsOverview | null }>()
const { t } = useI18n()

const SIZE = 96
const STROKE = 8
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

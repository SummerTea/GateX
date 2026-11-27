<template>
  <p v-if="!hasData" class="flex items-center justify-center text-body text-ink-400" :style="{ height: `${size}px` }" data-test="chart-empty">{{ t('chart.noData') }}</p>
  <div v-else class="flex flex-wrap items-center gap-4" data-test="chart-donut">
    <svg :width="size" :height="size" viewBox="0 0 100 100" class="shrink-0 -rotate-90" role="img" :aria-label="ariaLabel || t('chart.donut')">
      <circle
        v-for="a in arcs"
        :key="a.i"
        cx="50"
        cy="50"
        :r="R"
        fill="none"
        :class="a.cls"
        :stroke-width="STROKE"
        :stroke-dasharray="`${a.len} ${C - a.len}`"
        :stroke-dashoffset="-a.start"
        data-test="chart-arc"
      />
    </svg>
    <ul v-if="legend" class="min-w-0 flex-1 space-y-1 text-body" data-test="chart-legend">
      <li v-for="(s, i) in slices" :key="i">
        <!-- Selectable: a row is a button (the slice it names is what the page then shows in detail). -->
        <component :is="selectable ? 'button' : 'div'" :type="selectable ? 'button' : undefined" :class="['flex w-full items-center gap-2 text-left', selectable && 'rounded px-1 py-0.5 hover:bg-ink-100']" :data-test="selectable ? 'chart-legend-item' : undefined" @click="selectable && emit('select', i)">
          <span :class="['h-2.5 w-2.5 shrink-0 rounded-full', cls(i).bg]" aria-hidden="true"></span>
          <span class="min-w-0 flex-1 truncate text-fg">{{ s.label }}</span>
          <span class="shrink-0 tabular-nums text-fg-muted">{{ format(s.value) }} · {{ pct(i) }}</span>
        </component>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { SERIES_CLASSES, shares, type Slice } from './scale'

const props = withDefaults(
  defineProps<{ slices: Slice[]; size?: number; ariaLabel?: string; formatValue?: (n: number) => string; selectable?: boolean; /** False when a table beside the ring names the slices. */ legend?: boolean }>(),
  { size: 120, ariaLabel: undefined, formatValue: undefined, selectable: false, legend: true }
)
const emit = defineEmits<{ (e: 'select', index: number): void }>()

const { t } = useI18n()
// The ring of AIStack's recharts Pie (inner radius 56 of an outer 92) with its 2° padding between slices.
const R = 37
const STROKE = 19
const C = 2 * Math.PI * R
const GAP = (2 / 360) * C
const share = computed(() => shares(props.slices))
const hasData = computed(() => share.value.some((s) => s > 0))
const cls = (i: number) => SERIES_CLASSES[(props.slices[i]?.colour ?? i) % SERIES_CLASSES.length]
const arcs = computed(() => {
  let start = 0
  return share.value.map((s, i) => {
    const len = s * C
    const a = { i, start, len: share.value.filter((x) => x > 0).length > 1 ? Math.max(len - GAP, len / 2) : len, cls: cls(i).stroke }
    start += s * C
    return a
  }).filter((a) => a.len > 0)
})
const pct = (i: number): string => `${(share.value[i] * 100).toFixed(share.value[i] > 0 && share.value[i] < 0.1 ? 1 : 0)}%`
const format = (n: number): string => (!Number.isFinite(n) ? '-' : props.formatValue ? props.formatValue(n) : String(n))
</script>

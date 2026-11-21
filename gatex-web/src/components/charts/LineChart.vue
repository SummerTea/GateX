<template>
  <p v-if="points.length === 0" class="flex items-center justify-center text-body text-fg-muted" :style="{ height: `${height}px` }" data-test="chart-empty">{{ t('chart.noData') }}</p>
  <figure v-else class="m-0" data-test="chart-line">
    <svg
      :viewBox="`0 0 ${W} ${height}`"
      preserveAspectRatio="none"
      class="block w-full overflow-visible"
      :style="{ height: `${height}px` }"
      role="img"
      :aria-label="ariaLabel || t('chart.line')"
    >
      <line v-for="g in grid" :key="g" x1="0" :x2="W" :y1="g" :y2="g" class="stroke-border" stroke-width="1" vector-effect="non-scaling-stroke" />
      <path v-if="area && cs.length > 1" :d="shape.area" class="fill-brand-500 opacity-10" data-test="chart-area" />
      <path v-if="cs.length > 1" :d="shape.line" fill="none" class="stroke-brand-500" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" data-test="chart-line-path" />
    </svg>
    <!-- Dots are HTML so they stay round while the SVG stretches. -->
    <div class="pointer-events-none relative -mt-[var(--h)]" :style="{ '--h': `${height}px`, height: `${height}px` }" aria-hidden="true">
      <span
        v-for="(c, i) in cs"
        :key="i"
        class="pointer-events-auto absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-surface bg-brand-500"
        :style="{ left: `${(c.x / W) * 100}%`, top: `${c.y}px` }"
        :title="`${c.label} · ${format(c.value)}`"
        data-test="chart-point"
      ></span>
    </div>
    <figcaption class="mt-1 flex justify-between text-caption text-fg-muted">
      <span class="truncate">{{ points[0].label }}</span>
      <span v-if="points.length > 1" class="truncate">{{ points[points.length - 1].label }}</span>
    </figcaption>
  </figure>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { coords, paths, type ChartPoint } from './scale'

const props = withDefaults(
  defineProps<{
    points: ChartPoint[]
    /** Fill under the line. */
    area?: boolean
    height?: number
    ariaLabel?: string
    formatValue?: (n: number) => string
  }>(),
  { area: false, height: 160, ariaLabel: undefined, formatValue: undefined }
)

const { t } = useI18n()
const W = 600
const cs = computed(() => coords(props.points, W, props.height))
const shape = computed(() => paths(cs.value, props.height))
const grid = computed(() => [6, props.height / 2, props.height - 6])
/** A value that is not a number (a gap in the series) reads `-`, never `NaN`. */
const format = (n: number): string => (!Number.isFinite(n) ? '-' : props.formatValue ? props.formatValue(n) : String(n))
</script>

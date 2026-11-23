<template>
  <p v-if="empty" class="flex items-center justify-center text-body text-fg-muted" :style="{ height: `${height}px` }" data-test="chart-empty">{{ t('chart.noData') }}</p>

  <!-- Several series: a legend, an optional second axis on the right, one tooltip per x position. -->
  <figure v-else-if="multi" class="m-0" data-test="chart-multi">
    <ul class="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-fg-muted" data-test="chart-legend">
      <li v-for="(s, i) in series" :key="s.key" class="flex items-center gap-1.5" :data-test="`chart-legend-${s.key}`">
        <span :class="['h-0.5 w-4 shrink-0', colour(s, i).bg, s.dashed && 'opacity-60']" aria-hidden="true"></span>
        <span>{{ s.label }}</span>
      </li>
    </ul>
    <!-- What is under the finger or the pointer, in words: a touch screen has no hover tooltip. -->
    <p class="mb-1 min-h-[1rem] text-caption tabular-nums text-fg" data-test="chart-readout">{{ active === null ? '' : hoverText(active) }}</p>
    <!-- The axis maxima sit above the plot, out of the way of the peaks. -->
    <div class="relative pt-4">
      <svg
        :viewBox="`0 0 ${W} ${height}`"
        preserveAspectRatio="none"
        class="block w-full overflow-visible"
        :style="{ height: `${height}px` }"
        role="img"
        :aria-label="ariaLabel || t('chart.line')"
      >
        <line v-for="g in grid" :key="g" x1="0" :x2="W" :y1="g" :y2="g" class="stroke-border" stroke-width="1" vector-effect="non-scaling-stroke" />
        <template v-for="(s, i) in drawn" :key="s.key">
          <path v-if="area && s.cs.length > 1 && i === 0" :d="s.shape.area" :class="['opacity-10', colour(s, i).fill]" />
          <path
            v-if="s.cs.length > 1"
            :d="s.shape.line"
            fill="none"
            :class="colour(s, i).stroke"
            stroke-width="2"
            stroke-linejoin="round"
            :stroke-linecap="s.dashed ? undefined : 'round'"
            :stroke-dasharray="s.dashed ? '6 4' : undefined"
            vector-effect="non-scaling-stroke"
            :data-test="`chart-path-${s.key}`"
          />
        </template>
      </svg>
      <span class="pointer-events-none absolute left-0 top-0 text-caption tabular-nums text-fg-muted" data-test="chart-axis-left">{{ format(leftMax) }}</span>
      <span v-if="hasRight" class="pointer-events-none absolute right-0 top-0 text-caption tabular-nums text-fg-muted" data-test="chart-axis-right">{{ format(rightMax, 'right') }}</span>
      <!-- A column per x position, centred on its point: hovering or touching it names the time and every series' value there. -->
      <div class="absolute inset-x-0 bottom-0" :style="{ height: `${height}px` }" aria-hidden="true">
        <span
          v-for="(_label, i) in labels"
          :key="i"
          class="absolute top-0 h-full hover:bg-canvas-hover hover:opacity-50"
          :style="column(i)"
          :title="hoverText(i)"
          data-test="chart-hover"
          @mouseenter="active = i"
          @click="active = i"
        ></span>
      </div>
    </div>
    <figcaption class="mt-1 flex justify-between text-caption text-fg-muted">
      <span class="truncate">{{ labels[0] }}</span>
      <span v-if="labels.length > 1" class="truncate">{{ labels[labels.length - 1] }}</span>
    </figcaption>
  </figure>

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
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { axisMax, coords, paths, SERIES_CLASSES, type ChartPoint, type ChartSeries } from './scale'

const props = withDefaults(
  defineProps<{
    /** One series, drawn with dots (the simple chart). */
    points?: ChartPoint[]
    /** Several series sharing the x positions of the first one: legend, optional right axis, one tooltip per position. */
    series?: ChartSeries[]
    /** Fill under the line (the first series of a multi-series chart). */
    area?: boolean
    height?: number
    ariaLabel?: string
    /** Formats a value of the left axis and of a series without its own formatter. */
    formatValue?: (n: number) => string
  }>(),
  { points: () => [], series: undefined, area: false, height: 160, ariaLabel: undefined, formatValue: undefined }
)

const { t } = useI18n()
const W = 600
const multi = computed(() => (props.series?.length ?? 0) > 0)
const empty = computed(() => (multi.value ? (props.series ?? []).every((s) => s.points.length === 0) : props.points.length === 0))

/* ---- one series ---- */
const cs = computed(() => coords(props.points, W, props.height))
const shape = computed(() => paths(cs.value, props.height))
const grid = computed(() => [6, props.height / 2, props.height - 6])
/** A value that is not a number (a gap in the series) reads `-`, never `NaN`. */
const format = (n: number, axis: 'left' | 'right' = 'left'): string => {
  if (!Number.isFinite(n)) return '-'
  const f = axis === 'right' ? rightFormat.value : leftFormat.value
  return f ? f(n) : String(n)
}

/* ---- several series ---- */
const series = computed(() => props.series ?? [])
const labels = computed(() => (series.value[0]?.points ?? []).map((p) => p.label))
const leftMax = computed(() => axisMax(series.value.filter((s) => s.axis !== 'right').flatMap((s) => s.points.map((p) => p.value))))
const hasRight = computed(() => series.value.some((s) => s.axis === 'right'))
const rightMax = computed(() => series.value.find((s) => s.axis === 'right' && s.max)?.max ?? axisMax(series.value.filter((s) => s.axis === 'right').flatMap((s) => s.points.map((p) => p.value))))
/** The left axis is formatted by the chart's formatter, else by the first left series' own (a chart whose series each know their unit). */
const leftFormat = computed(() => props.formatValue ?? series.value.find((s) => s.axis !== 'right' && s.formatValue)?.formatValue)
const rightFormat = computed(() => series.value.find((s) => s.axis === 'right')?.formatValue)
const drawn = computed(() =>
  series.value.map((s) => {
    const list = coords(s.points, W, props.height, 6, s.axis === 'right' ? rightMax.value : leftMax.value)
    return { ...s, cs: list, shape: paths(list, props.height) }
  })
)
const colour = (s: ChartSeries, i: number) => SERIES_CLASSES[(s.colour ?? i) % SERIES_CLASSES.length]
const valueOf = (s: ChartSeries, i: number): string => {
  const v = s.points[i]?.value
  if (v === undefined || !Number.isFinite(v)) return '-'
  const f = s.formatValue ?? props.formatValue
  return f ? f(v) : String(v)
}
const active = ref<number | null>(null)
/** The box of the hover column of position `i`: centred on the point the chart draws there (see `coords`). */
function column(i: number): { left: string; width: string } {
  const n = labels.value.length
  if (n <= 1) return { left: '0%', width: '100%' }
  const step = ((W - 12) / (n - 1) / W) * 100
  const x = ((6 + ((W - 12) * i) / (n - 1)) / W) * 100
  // The end columns stop at the edges of the chart.
  const left = Math.max(0, x - step / 2)
  const right = Math.min(100, x + step / 2)
  return { left: `${left.toFixed(3)}%`, width: `${(right - left).toFixed(3)}%` }
}
const hoverText = (i: number): string => `${labels.value[i] ?? ''} · ${series.value.map((s) => `${s.label} ${valueOf(s, i)}`).join(' · ')}`
</script>

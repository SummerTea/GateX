<template>
  <p v-if="items.length === 0" class="flex items-center justify-center text-body text-ink-400" :style="{ height: `${height}px` }" data-test="chart-empty">{{ t('chart.noData') }}</p>
  <div v-else ref="root" class="flex flex-col" :style="{ height: `${height}px` }" role="img" :aria-label="ariaLabel || t('chart.bar')" data-test="chart-bar">
    <!-- The bars have the track to themselves: 100% of it is the largest value, whatever the labels below need. -->
    <div class="flex min-h-0 flex-1" :style="{ gap: `${gap}px` }" aria-hidden="true" data-test="chart-bar-track">
      <div v-for="(it, i) in items" :key="i" class="relative h-full min-w-0 flex-1">
        <div
          v-if="share(it.value) > 0"
          class="absolute bottom-0 left-1/2 w-full max-w-[48px] -translate-x-1/2 rounded-t bg-brand-500 hover:bg-brand-400"
          :style="{ height: `${share(it.value) * 100}%` }"
          :title="`${it.label} · ${format(it.value)}`"
          data-test="chart-bar-item"
        ></div>
      </div>
    </div>
    <div class="mt-1 flex shrink-0 overflow-hidden text-caption text-ink-500" :style="{ gap: `${gap}px` }" aria-hidden="true" data-test="chart-bar-labels">
      <!-- Every bar keeps its slot so a label stays under its bar; a thinned row lets the label run over the empty slots after it. -->
      <span v-for="(it, i) in items" :key="i" :class="['min-w-0 flex-1', wrapLabels ? 'break-words text-center leading-tight' : labelEvery === 1 ? 'truncate text-center' : 'whitespace-nowrap']" data-test="chart-bar-label">{{ i % labelEvery === 0 ? it.label : '' }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { axisMax, type ChartPoint } from './scale'

const props = withDefaults(
  defineProps<{
    items: ChartPoint[]
    height?: number
    ariaLabel?: string
    formatValue?: (n: number) => string
    /** Few bars with short, fixed labels (buckets): every label is written whole, on two lines where it must (at the hyphen), never cut. */
    wrapLabels?: boolean
  }>(),
  { height: 140, ariaLabel: undefined, formatValue: undefined, wrapLabels: false }
)

const { t } = useI18n()
const max = computed(() => axisMax(props.items.map((i) => i.value)))
/** 0..1 of the track; a negative or non-finite value draws nothing. */
const share = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.min(n / max.value, 1) : 0)
const format = (n: number): string => (!Number.isFinite(n) ? '-' : props.formatValue ? props.formatValue(n) : String(n))

/*
 * Many bars in a narrow box: the gap shrinks before the bars do, and only every nth label is written.
 * The width is measured; until it is known (and where it cannot be) the narrowest content box the
 * layout has, a 390px phone, is assumed.
 */
const FALLBACK_WIDTH = 320
/** Room one label needs to be readable (a `MM-DD` day and some air). */
const LABEL_WIDTH = 44
const root = ref<HTMLElement | null>(null)
const width = ref(0)
let observer: ResizeObserver | null = null
// The box only exists while there is data.
watch(
  root,
  (el) => {
    observer?.disconnect()
    observer = null
    if (!el) return
    width.value = el.clientWidth
    if (typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(() => (width.value = el.clientWidth))
    observer.observe(el)
  },
  { flush: 'post', immediate: true }
)
onBeforeUnmount(() => observer?.disconnect())

/** Width one bar has, gap included. */
const slot = computed(() => (width.value > 0 ? width.value : FALLBACK_WIDTH) / Math.max(props.items.length, 1))
const gap = computed(() => (slot.value >= 36 ? 12 : slot.value >= 14 ? 4 : slot.value >= 6 ? 2 : 1))
const labelEvery = computed(() => (props.wrapLabels ? 1 : Math.max(1, Math.ceil(LABEL_WIDTH / slot.value))))
</script>

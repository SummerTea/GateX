<template>
  <!-- AIStack dashboard filter row (no card, no caption): the quick ranges, the arrows and the two days of the window, the granularity; 刷新 at the right. -->
  <div class="flex flex-wrap items-center gap-2" data-test="dash-filters">
    <Segmented :model-value="active" :options="presetOptions" :label="t('dash.window')" size="md" data-test="dash-presets" @update:model-value="pickPreset" />
    <GxButton :disabled="!earlier" :aria-label="t('dash.previousPeriod')" :title="t('dash.previousPeriod')" data-test="dash-prev" @click="shift(-1)">
      <template #icon><GxIcon name="chevronLeft" /></template>
    </GxButton>
    <div class="gx-field h-ctl w-auto gap-2 px-[11px]" data-test="dash-window">
      <input v-model="from" type="date" :max="today" :aria-label="t('dash.start')" class="dash-range-input" data-test="dash-start" @change="apply" />
      <GxIcon name="arrowRight" class="shrink-0 text-ink-300" aria-hidden="true" />
      <input v-model="to" type="date" :max="today" :aria-label="t('dash.end')" class="dash-range-input" data-test="dash-end" @change="apply" />
    </div>
    <span :title="later ? t('dash.nextPeriod') : t('dash.latestPeriod')">
      <GxButton :disabled="!later" :aria-label="later ? t('dash.nextPeriod') : t('dash.latestPeriod')" data-test="dash-next" @click="shift(1)">
        <template #icon><GxIcon name="chevronRight" /></template>
      </GxButton>
    </span>
    <span v-if="zone" class="text-caption text-ink-500" :title="t('dash.zoneHint')" data-test="dash-zone">{{ zone }}</span>
    <!-- Why the hours cannot be picked is the title of the field; it is a choice among two, not a message. -->
    <div class="w-[112px] max-w-full" :title="hourly ? undefined : t('team.dashboard.hourlyLimit', { max: HOURLY_MAX_DAYS })" data-test="dash-granularity-box">
      <GxSelect id="dash-granularity" :model-value="granularity" :options="granularityOptions" :searchable="false" :aria-label="t('team.dashboard.granularity')" data-test="dash-granularity" @update:model-value="pickGranularity" />
    </div>
    <slot />
    <GxButton :loading="busy" class="ml-auto" data-test="dash-refresh" @click="emit('refresh')">
      <template #icon><GxIcon name="refresh" /></template>
      {{ t('ops.refresh') }}
    </GxButton>
    <p v-if="issue" class="w-full text-body text-danger-500" data-test="dash-range-error">{{ issue === 'long' ? t('dash.rangeTooLong', { days: MAX_RANGE_DAYS }) : t('dash.rangeOrder') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton, GxSelect } from '@/components/base'
import { Segmented } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { getZone, zoneNote } from '@/utils/serverZone'
import { dayText } from '@/utils/zoned'
import { dayRange, HOURLY_MAX_DAYS, hourlyAllowed, localInput, MAX_RANGE_DAYS, presetRange, rangeIssue, shiftRange, type DashRange, type Granularity, type PresetKey } from '../dashboardRange'

/**
 * The filters every dashboard page shares, laid out as AIStack's: the quick ranges (今日 昨日 近 7 天 近 30 天), the arrows
 * that move the window one period back or on (the later arrow is off at the latest period), the first and last DAY of the
 * window (the last day being today runs up to now), the granularity (hours only for a window of at most 7 days) and the
 * refresh. All in the SERVER's zone; when it is not the browser's its offset is named beside the window. A window with
 * minutes (an address, a rolling day) shows its days here and keeps its minutes until another is picked. Page-specific
 * filters go in the slot.
 */
const props = defineProps<{ range: DashRange; granularity: Granularity; busy: boolean }>()
const emit = defineEmits<{ (e: 'update:range', r: DashRange): void; (e: 'update:granularity', g: Granularity): void; (e: 'refresh'): void }>()
const { t } = useI18n()

const SEGMENTED: PresetKey[] = ['today', 'yesterday', 'last7d', 'last30d']
const zone = zoneNote()
const dayOf = (ms: number): string => dayText(ms, getZone())
const from = ref(dayOf(props.range.start.getTime()))
const to = ref(dayOf(props.range.end.getTime() - 1))
const issue = ref<'' | 'order' | 'long'>('')
watch(
  () => props.range,
  (r) => {
    from.value = dayOf(r.start.getTime())
    to.value = dayOf(r.end.getTime() - 1)
    issue.value = ''
  }
)

/** The clock of the page, to the minute: "today" (the latest day of the fields) and whether the arrow on has anywhere to go move with it. */
const clock = ref(Date.now())
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => (timer = setInterval(() => (clock.value = Date.now()), 15_000)))
onBeforeUnmount(() => clearInterval(timer))
const today = computed(() => dayOf(clock.value))
/** The quick range the window IS (it came from one): after an arrow or a picked day it is a custom window, nothing is pressed (as AIStack). */
const active = computed(() => (props.range.preset && SEGMENTED.includes(props.range.preset) ? props.range.preset : ''))
// Only for whether the arrows are enabled; a click works out its window from the clock at that moment.
const earlier = computed(() => shiftRange(props.range, -1, new Date(clock.value)))
const later = computed(() => shiftRange(props.range, 1, new Date(clock.value)))
const hourly = computed(() => hourlyAllowed(props.range))
const presetOptions = computed(() => SEGMENTED.map((p) => ({ value: p, label: t(`dash.presets.${p}`) })))
const granularityOptions = computed(() => [
  { value: 'hour', label: t('team.dashboard.byHour'), disabled: !hourly.value },
  { value: 'day', label: t('team.dashboard.byDay') }
])

/** AIStack: a day or two are read by the hour, a week or a month by the day. */
function pickPreset(key: string): void {
  if (!SEGMENTED.includes(key as PresetKey)) return
  emit('update:granularity', key === 'today' || key === 'yesterday' ? 'hour' : 'day')
  emit('update:range', presetRange(key as PresetKey))
}

function pickGranularity(g: string | number | boolean | null): void {
  if (g === 'hour' || g === 'day') emit('update:granularity', g)
}

function shift(dir: -1 | 1): void {
  clock.value = Date.now()
  const r = shiftRange(props.range, dir, new Date(clock.value))
  if (r) emit('update:range', r)
}

/** Both days picked (a native date field answers only once its date is whole): the window, or the reason it is not one. */
function apply(): void {
  clock.value = Date.now()
  const r = dayRange(from.value, to.value, new Date(clock.value))
  if (!r) {
    issue.value = ''
    return
  }
  issue.value = rangeIssue(r)
  const same = localInput(r.start) === localInput(props.range.start) && localInput(r.end) === localInput(props.range.end)
  if (!issue.value && !same) emit('update:range', r)
}
</script>

<style scoped>
.dash-range-input {
  min-width: 0;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--text);
  font-size: var(--font-size);
  line-height: 20px;
  outline: none;
}
.dash-range-input::-webkit-calendar-picker-indicator {
  cursor: pointer;
  opacity: 0.35;
}
.dash-range-input::-webkit-calendar-picker-indicator:hover {
  opacity: 0.7;
}
</style>

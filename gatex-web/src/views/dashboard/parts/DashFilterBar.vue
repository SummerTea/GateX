<template>
  <!-- AIStack dashboard filter row (no card, no caption): the window as one range field, the granularity, 刷新 at the right. -->
  <div class="flex flex-wrap items-center gap-2" data-test="dash-filters">
    <div class="w-[120px] max-w-full">
      <GxSelect id="dash-preset" model-value="" :options="presetOptions" :placeholder="t('dash.preset')" :aria-label="t('dash.preset')" :searchable="false" data-test="dash-preset" @update:model-value="pickPreset" />
    </div>
    <!-- Typing changes nothing until the window is applied (the button, Enter, or leaving the field). -->
    <form class="flex flex-wrap items-center gap-2" novalidate :aria-label="t('dash.window')" data-test="dash-window-form" @submit.prevent="apply">
      <div class="gx-field h-ctl w-auto gap-2 px-[11px]">
        <input v-model="from" type="datetime-local" :aria-label="t('dash.start')" class="dash-range-input" data-test="dash-start" @blur="apply" />
        <GxIcon name="arrowRight" class="shrink-0 text-ink-300" aria-hidden="true" />
        <input v-model="to" type="datetime-local" :aria-label="t('dash.end')" class="dash-range-input" data-test="dash-end" @blur="apply" />
      </div>
      <GxButton type="submit" data-test="dash-apply">{{ t('dash.apply') }}</GxButton>
      <span v-if="zone" class="text-caption text-ink-500" :title="t('dash.zoneHint')" data-test="dash-zone">{{ zone }}</span>
    </form>
    <Segmented :model-value="granularity" :options="granularityOptions" :label="t('team.dashboard.granularity')" size="md" data-test="dash-granularity" @update:model-value="(g) => emit('update:granularity', g)" />
    <slot />
    <GxButton :loading="busy" class="ml-auto" data-test="dash-refresh" @click="emit('refresh')">
      <template #icon><GxIcon name="refresh" /></template>
      {{ t('ops.refresh') }}
    </GxButton>
    <p v-if="issue" class="w-full text-body text-danger-500" data-test="dash-range-error">{{ issue === 'long' ? t('dash.rangeTooLong', { days: MAX_RANGE_DAYS }) : t('dash.rangeOrder') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton, GxSelect } from '@/components/base'
import { Segmented } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { zoneNote } from '@/utils/serverZone'
import { HOURLY_MAX_DAYS, MAX_RANGE_DAYS, hourlyAllowed, localInput, parseLocal, pickedRange, PRESETS, presetRange, rangeIssue, type DashRange, type Granularity, type PresetKey } from '../dashboardRange'

/**
 * The filters every dashboard page shares: the window (a preset, or a start and an end to the minute in the SERVER's
 * zone, applied when both are valid and the user applies them, otherwise the reason is shown and the window stays),
 * the granularity (hours only for a window of at most 7 days) and the refresh. Page-specific filters go in the slot.
 * When the server's zone is not the browser's its offset is named beside the window.
 */
const props = defineProps<{ range: DashRange; granularity: Granularity; busy: boolean }>()
const emit = defineEmits<{ (e: 'update:range', r: DashRange): void; (e: 'update:granularity', g: Granularity): void; (e: 'refresh'): void }>()
const { t } = useI18n()

const zone = zoneNote()
const from = ref(localInput(props.range.start))
const to = ref(localInput(props.range.end))
const issue = ref<'' | 'order' | 'long'>('')
watch(
  () => props.range,
  (r) => {
    from.value = localInput(r.start)
    to.value = localInput(r.end)
    issue.value = ''
  }
)

const presetOptions = computed(() => PRESETS.map((p) => ({ value: p, label: t(`dash.presets.${p}`) })))
const granularityOptions = computed<Array<{ value: Granularity; label: string; disabled?: boolean; reason?: string }>>(() => [
  { value: 'hour', label: t('team.dashboard.byHour'), disabled: !hourlyAllowed(props.range), reason: t('team.dashboard.hourlyLimit', { max: HOURLY_MAX_DAYS }) },
  { value: 'day', label: t('team.dashboard.byDay') }
])

function pickPreset(key: string | number | boolean | null): void {
  if (typeof key === 'string') emit('update:range', presetRange(key as PresetKey))
}

function apply(): void {
  const start = parseLocal(from.value)
  const end = parseLocal(to.value)
  // A field being typed in (not a whole date and time yet) is not a window: nothing is said until it is applied by hand.
  if (!start || !end) {
    issue.value = from.value && to.value ? 'order' : ''
    return
  }
  issue.value = rangeIssue({ start, end })
  const same = localInput(start) === localInput(props.range.start) && localInput(end) === localInput(props.range.end)
  if (!issue.value && !same) emit('update:range', pickedRange(start, end))
}
</script>

<style scoped>
.dash-range-input {
  min-width: 0;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--text);
  font-size: 13px;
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

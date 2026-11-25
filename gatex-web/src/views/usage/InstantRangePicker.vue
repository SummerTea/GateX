<template>
  <UsagePopover ref="pop" :label="t('usageAll.filter.time')" block @open="onOpen">
    <template #trigger="{ toggle, open }">
      <button
        type="button"
        class="fit-control flex h-ctl w-full min-w-0 items-center gap-2 rounded border border-border-strong bg-surface px-2.5 text-left text-body outline-none transition-colors hover:border-brand-500 focus-visible:border-brand-500"
        :aria-label="t('usageAll.filter.time')"
        :aria-expanded="open"
        data-test="time-filter"
        @click="toggle"
      >
        <GxIcon name="calendar" class="shrink-0 text-icon" />
        <span class="min-w-0 flex-1 truncate tabular-nums" :class="isOpen ? 'text-fg-muted' : 'text-fg'">{{ summary }}</span>
      </button>
    </template>
    <div class="flex flex-col gap-3 p-3 sm:flex-row" data-test="time-panel">
      <ul class="flex flex-row flex-wrap gap-1 sm:w-28 sm:flex-col" :aria-label="t('usageAll.filter.time')">
        <li v-for="p in PRESETS" :key="p">
          <button type="button" class="w-full rounded px-2 py-1 text-left text-body text-fg hover:bg-canvas-hover" :data-test="`time-preset-${p}`" @click="pick(p)">
            {{ t(`usageAll.filter.preset.${p}`) }}
          </button>
        </li>
      </ul>
      <div class="flex flex-col gap-2 sm:w-60">
        <input v-model="from" type="datetime-local" step="1" class="h-ctl w-full rounded border border-border-strong bg-surface px-2 text-body text-fg outline-none focus:border-brand-500" :aria-label="t('usageAll.filter.from')" data-test="time-from" />
        <input v-model="to" type="datetime-local" step="1" class="h-ctl w-full rounded border border-border-strong bg-surface px-2 text-body text-fg outline-none focus:border-brand-500" :aria-label="t('usageAll.filter.to')" data-test="time-to" />
        <p v-if="problem" class="text-caption text-danger-500" role="alert">{{ problem }}</p>
        <div class="flex justify-end">
          <GxButton size="sm" variant="primary" data-test="time-apply" @click="confirm">{{ t('usageAll.filter.apply') }}</GxButton>
        </div>
      </div>
    </div>
  </UsagePopover>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton } from '@/components/base'
import { GxIcon } from '@/components/icons'
import UsagePopover from './UsagePopover.vue'
import { parseWallSeconds, TEAM_RANGE_MAX_DAYS, wallSeconds, type InstantRange } from './usageFilters'

/**
 * The time window to the second (AIStack's RangePicker with showTime): presets, or two wall times in the
 * browser's zone. Open on both ends = the last 24 hours up to each search (the default, not outlined).
 */
const props = defineProps<{ modelValue: InstantRange }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: InstantRange): void }>()
const { t } = useI18n()

const PRESETS = ['last24h', 'today', 'yesterday', 'last7d', 'last14d', 'last30d'] as const
type Preset = (typeof PRESETS)[number]

const pop = ref<InstanceType<typeof UsagePopover> | null>(null)
const from = ref('')
const to = ref('')
const problem = ref('')

const isOpen = computed(() => !props.modelValue.from && !props.modelValue.to)
const shown = (s: string) => s.replace('T', ' ')
const summary = computed(() => (isOpen.value ? t('usageAll.filter.last24h') : `${shown(props.modelValue.from) || '…'} ~ ${shown(props.modelValue.to) || '…'}`))

function onOpen(): void {
  from.value = props.modelValue.from
  to.value = props.modelValue.to
  problem.value = ''
}

/** A datetime-local value to the second: a browser drops `:00` seconds, or adds milliseconds (`.000`). */
function norm(raw: string): string {
  const s = raw.replace(/\.\d+$/, '')
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s) ? `${s}:00` : s
}

function windowOf(p: Preset, now = new Date()): InstantRange {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const back = (days: number) => new Date(now.getTime() - days * 86400000)
  switch (p) {
    case 'last24h':
      return { from: '', to: '' }
    case 'today':
      return { from: wallSeconds(midnight), to: wallSeconds(now) }
    case 'yesterday':
      return { from: wallSeconds(new Date(midnight.getFullYear(), midnight.getMonth(), midnight.getDate() - 1)), to: wallSeconds(midnight) }
    case 'last7d':
      return { from: wallSeconds(back(7)), to: wallSeconds(now) }
    case 'last14d':
      return { from: wallSeconds(back(14)), to: wallSeconds(now) }
    default:
      return { from: wallSeconds(back(30)), to: wallSeconds(now) }
  }
}

function pick(p: Preset): void {
  emit('update:modelValue', windowOf(p))
  pop.value?.close(true)
}

function confirm(): void {
  const r = { from: norm(from.value), to: norm(to.value) }
  const a = r.from ? parseWallSeconds(r.from) : null
  const b = r.to ? parseWallSeconds(r.to) : null
  if ((r.from && !a) || (r.to && !b)) return void (problem.value = t('team.usage.rangeInverted'))
  if (a && b && a.getTime() >= b.getTime()) return void (problem.value = t('team.usage.rangeInverted'))
  if (a && b && b.getTime() - a.getTime() > TEAM_RANGE_MAX_DAYS * 86400000) return void (problem.value = t('team.usage.rangeTooLarge', { max: TEAM_RANGE_MAX_DAYS }))
  emit('update:modelValue', r)
  pop.value?.close(true)
}
</script>

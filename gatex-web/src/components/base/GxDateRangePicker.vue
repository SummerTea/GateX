<template>
  <div class="relative" ref="containerRef">
    <button
      ref="triggerRef"
      type="button"
      aria-haspopup="dialog"
      :aria-expanded="isOpen"
      @click="toggle"
      :class="['date-picker-trigger', isOpen && 'date-picker-trigger-open']"
    >
      <span class="date-picker-value">
        {{ displayValue }}
      </span>
      <!-- antd RangePicker: the calendar mark at the right end -->
      <span class="date-picker-icon">
        <GxIcon name="calendar" />
      </span>
    </button>

    <!-- Into the open modal that holds the trigger, else body (useModalPortal). -->
    <Teleport :to="portalTarget">
    <Transition name="date-picker-dropdown">
      <div v-if="isOpen" ref="panelRef" class="date-picker-dropdown" role="dialog" :style="panelStyle">
        <!-- Quick presets -->
        <div class="date-picker-presets">
          <button
            v-for="preset in presets"
            type="button"
            :key="preset.value"
            @click="selectPreset(preset)"
            :class="['date-picker-preset', isPresetActive(preset) && 'date-picker-preset-active']"
          >
            {{ t(preset.labelKey) }}
          </button>
        </div>

        <div class="date-picker-divider"></div>

        <!-- Custom date range inputs -->
        <div class="date-picker-custom">
          <div class="date-picker-field">
            <label class="date-picker-label">{{ t('dates.startDate') }}</label>
            <input
              type="date"
              v-model="localStartDate"
              :max="localEndDate || tomorrow()"
              class="date-picker-input"
              @change="onDateChange"
            />
          </div>
          <div class="date-picker-separator">
            <GxIcon name="arrowRight" />
          </div>
          <div class="date-picker-field">
            <label class="date-picker-label">{{ t('dates.endDate') }}</label>
            <input
              type="date"
              v-model="localEndDate"
              :min="localStartDate"
              :max="tomorrow()"
              class="date-picker-input"
              @change="onDateChange"
            />
          </div>
        </div>

        <!-- Apply button -->
        <div class="date-picker-actions">
          <button type="button" @click="apply" class="date-picker-apply">
            {{ t('dates.apply') }}
          </button>
        </div>
      </div>
    </Transition>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'
import { useOverlayLayer } from './internal/overlayStack'
import { useModalPortal } from './internal/modalPortal'

interface DatePreset {
  labelKey: string
  value: string
  getRange: () => { start: string; end: string }
}

interface Props {
  startDate: string
  endDate: string
}

interface Emits {
  (e: 'update:startDate', value: string): void
  (e: 'update:endDate', value: string): void
  (e: 'change', range: { startDate: string; endDate: string; preset: string | null }): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const { t, locale } = useI18n()

const isOpen = ref(false)
const containerRef = ref<HTMLElement | null>(null)
const triggerRef = ref<HTMLElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
const triggerRect = ref<DOMRect | null>(null)
const portalTarget = useModalPortal(containerRef, isOpen)

const { zIndex } = useOverlayLayer(isOpen, {
  close: () => {
    isOpen.value = false
  },
  closeOnOutside: true,
  contains: (target) => !!(containerRef.value?.contains(target) || panelRef.value?.contains(target))
})

const updateRect = () => {
  if (triggerRef.value) triggerRect.value = triggerRef.value.getBoundingClientRect()
}

const panelStyle = computed(() => {
  const r = triggerRect.value
  if (!r) return { zIndex: zIndex.value }
  return {
    position: 'fixed' as const,
    top: `${r.bottom + 4}px`,
    left: `${Math.max(8, Math.min(r.left, window.innerWidth - 328))}px`,
    zIndex: zIndex.value
  }
})
const localStartDate = ref(props.startDate)
const localEndDate = ref(props.endDate)
const activePreset = ref<string | null>(null)

const today = () => formatDateToString(new Date())

// Tomorrow's date - used for max date to handle timezone differences
// When user is in a timezone behind the server, "today" on server might be "tomorrow" locally
const tomorrow = () => {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  return formatDateToString(d)
}

// Helper function to format date to YYYY-MM-DD using local timezone
const formatDateToString = (date: Date): string => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const presets: DatePreset[] = [
  {
    labelKey: 'dates.today',
    value: 'today',
    getRange: () => {
      const t = today()
      return { start: t, end: t }
    }
  },
  {
    labelKey: 'dates.last7Days',
    value: '7days',
    getRange: () => {
      const d = new Date()
      d.setDate(d.getDate() - 6)
      return { start: formatDateToString(d), end: today() }
    }
  },
  {
    labelKey: 'dates.last30Days',
    value: '30days',
    getRange: () => {
      const d = new Date()
      d.setDate(d.getDate() - 29)
      return { start: formatDateToString(d), end: today() }
    }
  },
  {
    labelKey: 'dates.thisMonth',
    value: 'thisMonth',
    getRange: () => {
      const now = new Date()
      const start = formatDateToString(new Date(now.getFullYear(), now.getMonth(), 1))
      return { start, end: today() }
    }
  }
]

const displayValue = computed(() => {
  if (activePreset.value) {
    const preset = presets.find((p) => p.value === activePreset.value)
    if (preset) return t(preset.labelKey)
  }

  if (localStartDate.value && localEndDate.value) {
    if (localStartDate.value === localEndDate.value) {
      return formatDate(localStartDate.value)
    }
    return `${formatDate(localStartDate.value)} - ${formatDate(localEndDate.value)}`
  }

  return t('dates.selectDateRange')
})

const formatDate = (dateStr: string): string => {
  const date = new Date(dateStr + 'T00:00:00')
  return date.toLocaleDateString(locale.value, { month: 'short', day: 'numeric' })
}

const isPresetActive = (preset: DatePreset): boolean => {
  return activePreset.value === preset.value
}

const selectPreset = (preset: DatePreset) => {
  const range = preset.getRange()
  localStartDate.value = range.start
  localEndDate.value = range.end
  activePreset.value = preset.value
}

const onDateChange = () => {
  // Check if current dates match any preset
  activePreset.value = null
  for (const preset of presets) {
    const range = preset.getRange()
    if (range.start === localStartDate.value && range.end === localEndDate.value) {
      activePreset.value = preset.value
      break
    }
  }
}

const toggle = () => {
  isOpen.value = !isOpen.value
}

const apply = () => {
  emit('update:startDate', localStartDate.value)
  emit('update:endDate', localEndDate.value)
  emit('change', {
    startDate: localStartDate.value,
    endDate: localEndDate.value,
    preset: activePreset.value
  })
  isOpen.value = false
}

// Restore the applied range after dismissal, including parent updates from Apply.
watch(isOpen, (open) => {
  if (open) {
    updateRect()
    window.addEventListener('scroll', updateRect, { capture: true, passive: true })
    window.addEventListener('resize', updateRect)
    return
  }
  window.removeEventListener('scroll', updateRect, { capture: true })
  window.removeEventListener('resize', updateRect)
  localStartDate.value = props.startDate
  localEndDate.value = props.endDate
  onDateChange()
}, { flush: 'post' })

// Sync local state with props
watch(
  () => props.startDate,
  (val) => {
    localStartDate.value = val
    onDateChange()
  }
)

watch(
  () => props.endDate,
  (val) => {
    localEndDate.value = val
    onDateChange()
  }
)

onMounted(() => {
  // Initialize active preset detection
  onDateChange()
})

onBeforeUnmount(() => {
  window.removeEventListener('scroll', updateRect, { capture: true })
  window.removeEventListener('resize', updateRect)
})
</script>

<style scoped>
/* antd RangePicker（AIStack tokens：30px、--border-primary、hover 加深、展开边框变蓝无阴影；日历标记在右） */
.date-picker-trigger {
  @apply flex h-ctl w-full cursor-pointer items-center gap-2 rounded bg-white px-[11px] text-body text-fg;
  border: 1px solid var(--border-primary);
  outline: none;
}
.date-picker-trigger:hover {
  border-color: rgba(17, 20, 24, 0.3);
}
.date-picker-trigger:focus-visible,
.date-picker-trigger-open,
.date-picker-trigger-open:hover {
  border-color: #1b52ab;
}

.date-picker-value {
  @apply min-w-0 flex-1 truncate text-left;
}

.date-picker-icon {
  @apply flex shrink-0 items-center text-ink-300;
}

.date-picker-dropdown {
  @apply min-w-[320px] overflow-hidden rounded bg-white text-fg;
  box-shadow:
    0 6px 16px 0 rgba(0, 0, 0, 0.08),
    0 3px 6px -4px rgba(0, 0, 0, 0.12),
    0 9px 28px 8px rgba(0, 0, 0, 0.05);
}

.date-picker-presets {
  @apply grid grid-cols-2 gap-1 p-2;
}

/* antd 预设：链接色文字，选中淡蓝底 */
.date-picker-preset {
  @apply h-ctl-sm rounded px-3 text-left text-body text-brand-600 transition-colors duration-150;
}
.date-picker-preset:hover {
  @apply bg-ink-100;
}

.date-picker-preset-active {
  @apply bg-brand-50 font-semibold text-brand-600;
}

.date-picker-divider {
  @apply border-t border-border;
}

.date-picker-custom {
  @apply flex items-end gap-2 p-3;
}

.date-picker-field {
  @apply flex-1;
}

.date-picker-label {
  @apply mb-1 block text-body text-fg;
}

.date-picker-input {
  @apply h-ctl w-full rounded bg-white px-[11px] text-body text-fg focus:outline-none;
  border: 1px solid var(--border-primary);
}
.date-picker-input:hover {
  border-color: rgba(17, 20, 24, 0.3);
}
.date-picker-input:focus {
  border-color: #1b52ab;
}

.date-picker-input::-webkit-calendar-picker-indicator {
  @apply cursor-pointer opacity-60 hover:opacity-100;
}

.date-picker-separator {
  @apply flex h-ctl items-center justify-center text-ink-300;
}

.date-picker-actions {
  @apply flex justify-end border-t border-border px-3 py-2;
}

.date-picker-apply {
  @apply h-ctl-sm rounded bg-brand-500 px-2 text-body text-white transition-colors duration-150;
  box-shadow: 0 1px 2px rgba(17, 20, 24, 0.1);
}
.date-picker-apply:hover {
  @apply bg-brand-600;
}

.date-picker-dropdown-enter-active,
.date-picker-dropdown-leave-active {
  transition: opacity 0.15s ease;
}

.date-picker-dropdown-enter-from,
.date-picker-dropdown-leave-to {
  opacity: 0;
}
</style>

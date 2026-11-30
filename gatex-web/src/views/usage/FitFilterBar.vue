<template>
  <!-- `isolate z-10` / `z-40` / `z-30`: as the house QueryFilter, the row above its floating panel, the whole form below the sidebar mask. -->
  <form ref="root" class="relative isolate z-10 min-w-0 flex-1" data-test="fit-filter" @submit.prevent="emit('search')" @keydown.enter="onEnter" @keydown.esc="onEsc">
    <div class="relative z-40 flex min-w-0 items-start gap-2">
      <div ref="zone" class="flex min-w-0 flex-1 items-start gap-2 overflow-hidden">
        <div v-for="f in primary" :key="f.key" :class="cellClass(f)" :data-field="f.key">
          <slot :name="`field-${f.key}`" />
        </div>
      </div>
      <div ref="actions" class="flex shrink-0 items-center gap-2" data-test="fit-filter-actions">
        <GxButton class="!px-0 w-[30px]" :aria-label="t('house.filter.reset')" :title="t('house.filter.reset')" data-test="qf-reset" @click="emit('reset')">
          <GxIcon name="refresh" />
        </GxButton>
        <span v-if="secondary.length" ref="toggle" class="relative inline-flex">
          <GxButton
            class="!px-0 w-[30px]"
            :aria-label="expanded ? t('usageAll.filter.less') : t('usageAll.filter.more')"
            :title="expanded ? t('usageAll.filter.less') : t('usageAll.filter.more')"
            :aria-expanded="expanded"
            data-test="qf-more"
            @click="expanded = !expanded"
          >
            <GxIcon name="filter" :class="expanded && 'text-brand-500'" />
          </GxButton>
          <span
            v-if="!expanded && hiddenActive > 0"
            class="pointer-events-none absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-500 px-1 text-caption leading-4 text-white"
            data-test="qf-badge"
          >
            {{ hiddenActive }}
          </span>
        </span>
        <GxButton type="submit" variant="primary" :auto-insert-space="false" class="min-w-[72px]" data-test="qf-search">{{ t('house.filter.search') }}</GxButton>
      </div>
      <!-- The page actions (AIStack extraActions: 导出) at the far right; the fields fit in what is left of the row. -->
      <div v-if="$slots.extra" ref="extra" class="ml-2 flex shrink-0 items-center gap-2" data-test="fit-filter-extra">
        <slot name="extra" />
      </div>
    </div>
    <!-- AIStack's 更多筛选 floats over the table (the house QueryFilter's popover): the table does not move. -->
    <div
      v-if="secondary.length"
      v-show="expanded"
      ref="more"
      class="gx-popover absolute inset-x-0 top-full z-30 mt-2 grid grid-cols-1 gap-2 p-3 sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))]"
      data-test="fit-filter-more"
    >
      <div v-for="f in secondary" :key="f.key" :class="['min-w-0', f.span === 2 && 'sm:col-span-2']" :data-field="f.key">
        <slot :name="`field-${f.key}`" />
      </div>
    </div>
  </form>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { countVisible, type FitField } from './fitFilter'

/**
 * AIStack's query filter (components/ui/QueryFilter.tsx): one row of as many fields as the width holds, the
 * rest in a 更多筛选 panel floating over the table, like the house QueryFilter's (which has a fixed row and so
 * cannot fit fields to the width): a click outside or Esc closes it. The 更多筛选 button counts the applied
 * filters it hides (`active` is set from the applied query, not the draft). Fields edit a draft; only 搜索 (or
 * Enter in a text field) applies it. Each field is the slot `field-<key>`; fields carry no caption (the control
 * names itself). The `extra` slot holds the page actions, at the far right of the row.
 */
const props = defineProps<{ fields: FitField[] }>()
const emit = defineEmits<{ (e: 'search'): void; (e: 'reset'): void }>()
const { t } = useI18n()

const root = ref<HTMLElement | null>(null)
const zone = ref<HTMLElement | null>(null)
const actions = ref<HTMLElement | null>(null)
const extra = ref<HTMLElement | null>(null)
const toggle = ref<HTMLElement | null>(null)
const more = ref<HTMLElement | null>(null)
const expanded = ref(false)

/** Before the first measurement (and without ResizeObserver): four tracks, the desktop default. */
const measured = ref<{ zone: number; actions: number } | null>(null)
const visibleCount = computed(() => (measured.value ? countVisible(props.fields, measured.value.zone, measured.value.actions) : Math.min(4, props.fields.length)))
const primary = computed(() => props.fields.slice(0, visibleCount.value))
const secondary = computed(() => props.fields.slice(visibleCount.value))
const hiddenActive = computed(() => secondary.value.filter((f) => f.active).length)

function cellClass(f: FitField): string[] {
  return ['min-w-0', f.span === 2 ? 'w-full sm:w-auto sm:flex-1 sm:min-w-[408px] sm:max-w-[488px]' : 'w-full sm:w-auto sm:flex-1 sm:min-w-[200px] sm:max-w-[240px]']
}

let observer: ResizeObserver | null = null
/** The toggle is measured as always present (it would otherwise change the width it depends on). */
const TOGGLE_RESERVE = 38
function measure(): void {
  // The zone keeps its flex width whatever it holds; while the panel is open the split stays as it is.
  if (!zone.value || !actions.value || expanded.value) return
  const hasToggle = secondary.value.length > 0
  const next = { zone: zone.value.clientWidth + actions.value.offsetWidth + 8, actions: actions.value.offsetWidth + (hasToggle ? 0 : TOGGLE_RESERVE) }
  if (next.zone <= 8) return
  if (!measured.value || measured.value.zone !== next.zone || measured.value.actions !== next.actions) measured.value = next
}
onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return
  observer = new ResizeObserver(measure)
  if (root.value) observer.observe(root.value)
  // The page actions change width while they work (the export's progress): the fields get what is left.
  if (extra.value) observer.observe(extra.value)
  measure()
})

// A click outside closes the floating panel (the house QueryFilter's rule); a select's teleported list and a menu
// count as inside.
function onPointerDown(e: Event): void {
  if (!expanded.value) return
  const el = e.target
  if (!(el instanceof Element) || root.value?.contains(el) || el.closest('.select-dropdown-portal,[role=listbox],[role=menu]')) return
  expanded.value = false
}
onMounted(() => document.addEventListener('pointerdown', onPointerDown))

/**
 * Esc closes the panel. With the focus in it (now hidden) the focus goes back to the 更多筛选 button that opened it,
 * not to the page; in the row it stays where it is. (A click outside leaves the focus where the click put it.)
 */
function onEsc(): void {
  if (!expanded.value) return
  const inside = !!more.value?.contains(document.activeElement)
  expanded.value = false
  if (inside) toggle.value?.querySelector('button')?.focus()
}
onBeforeUnmount(() => {
  observer?.disconnect()
  document.removeEventListener('pointerdown', onPointerDown)
})
watch(expanded, (open) => {
  if (!open) measure()
})

/** Enter in a text input searches exactly once (the native implicit submit is suppressed). */
function onEnter(e: KeyboardEvent): void {
  const el = e.target
  if (e.defaultPrevented || !(el instanceof HTMLInputElement)) return
  if (['button', 'submit', 'checkbox', 'radio'].includes(el.type)) return
  e.preventDefault()
  expanded.value = false
  emit('search')
}
</script>

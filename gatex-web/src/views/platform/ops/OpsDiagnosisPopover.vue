<template>
  <button
    ref="triggerRef"
    type="button"
    class="inline-flex h-6 w-6 items-center justify-center rounded text-icon hover:text-brand-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
    :aria-label="t('ops.health.diagnosis')"
    aria-haspopup="dialog"
    :aria-expanded="open"
    :aria-controls="open ? popupId : undefined"
    data-test="ops-diagnosis-open"
    @click="toggle"
  >
    <GxIcon name="questionCircle" size="16px" />
  </button>

  <!-- What the health rules say. Not modal: it is a disclosure, so it opens and closes with the trigger, Escape and a click outside. -->
  <Teleport to="body">
    <div
      v-if="open"
      :id="popupId"
      ref="popupRef"
      role="dialog"
      tabindex="-1"
      :aria-label="t('ops.health.diagnosis')"
      class="fixed z-[99999] overflow-y-auto rounded-lg border border-border bg-surface p-3 text-body text-fg shadow-modal outline-none"
      :style="style"
      data-test="ops-diagnosis-popup"
    >
      <button type="button" class="absolute right-1.5 top-1.5 rounded p-0.5 text-icon hover:bg-canvas-hover" :aria-label="t('common.close')" data-test="ops-diagnosis-close" @click="close(true)">
        <GxIcon name="close" size="14px" />
      </button>
      <ul class="space-y-3 pr-5" data-test="ops-diagnosis">
        <li v-for="(d, i) in items" :key="i" class="space-y-0.5" data-test="ops-diagnosis-item">
          <p class="flex items-baseline gap-2">
            <GxTag :tone="d.type === 'critical' ? 'danger' : d.type === 'warning' ? 'warning' : 'neutral'" class="shrink-0">{{ t(`ops.health.${d.type}`) }}</GxTag>
            <span>{{ t(`ops.diagnosis.${d.message}`, d.values ?? {}) }}</span>
          </p>
          <p class="text-caption text-fg-muted">{{ t(`ops.diagnosis.${d.impact}`) }}</p>
          <p v-if="d.action" class="text-caption text-brand-600">{{ t(`ops.diagnosis.${d.action}`) }}</p>
        </li>
      </ul>
    </div>
  </Teleport>
</template>

<script lang="ts">
let popupCounter = 0
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxTag } from '@/components/base'
import { GxIcon } from '@/components/icons'
import type { DiagnosisItem } from './diagnosis'

/**
 * The diagnosis of the health card behind its info mark. Placed in the viewport on every open and whenever the
 * list or the window changes: above the mark when it fits, below when that is roomier, never wider than the
 * screen, and scrolling inside itself when the list is longer than the room (so it is never lost off an edge).
 * Focus moves into it on open and returns to the mark on Escape and on close.
 */
const props = defineProps<{ items: DiagnosisItem[] }>()
const { t } = useI18n()

const popupId = `ops-diagnosis-popup-${++popupCounter}`
const MARGIN = 8
const WIDTH = 340

const open = ref(false)
const triggerRef = ref<HTMLElement | null>(null)
const popupRef = ref<HTMLElement | null>(null)
const style = ref<Record<string, string>>({ top: '0px', left: '0px', width: `${WIDTH}px` })

function place(): void {
  const trigger = triggerRef.value
  const popup = popupRef.value
  if (!trigger || !popup) return
  const r = trigger.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.min(WIDTH, vw - 2 * MARGIN)
  // The list at its natural height (the popup scrolls, so its own height may be the clipped one).
  const natural = popup.scrollHeight + 2
  const above = r.top - 2 * MARGIN
  const below = vh - r.bottom - 2 * MARGIN
  const up = natural <= above || (natural > below && above >= below)
  const room = Math.max(80, up ? above : below)
  const height = Math.min(natural, room)
  const left = Math.min(Math.max(r.left + r.width / 2 - width / 2, MARGIN), Math.max(MARGIN, vw - MARGIN - width))
  style.value = { top: `${up ? r.top - MARGIN - height : r.bottom + MARGIN}px`, left: `${left}px`, width: `${width}px`, maxHeight: `${room}px` }
}

function toggle(): void {
  if (open.value) close(false)
  else open.value = true
}

function close(returnFocus: boolean): void {
  if (!open.value) return
  open.value = false
  if (returnFocus) void nextTick(() => triggerRef.value?.focus())
}

const onOutside = (e: MouseEvent): void => {
  const target = e.target as Node | null
  if (!target || triggerRef.value?.contains(target) || popupRef.value?.contains(target)) return
  close(false)
}
const onViewport = (): void => place()
/** Escape closes wherever the focus is (in the popup or back on the mark) and puts it on the mark. */
const onKey = (e: KeyboardEvent): void => {
  if (e.key !== 'Escape') return
  e.stopPropagation()
  close(true)
}

watch(open, async (isOpen) => {
  if (isOpen) {
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('click', onOutside, true)
    window.addEventListener('resize', onViewport)
    window.addEventListener('scroll', onViewport, true)
    await nextTick()
    place()
    popupRef.value?.focus({ preventScroll: true })
  } else {
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('click', onOutside, true)
    window.removeEventListener('resize', onViewport)
    window.removeEventListener('scroll', onViewport, true)
  }
})
// The list changed while it is open (the window or the filters moved): measured again.
watch(
  () => props.items,
  async () => {
    if (!open.value) return
    await nextTick()
    place()
  },
  { deep: true }
)

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKey, true)
  document.removeEventListener('click', onOutside, true)
  window.removeEventListener('resize', onViewport)
  window.removeEventListener('scroll', onViewport, true)
})
</script>

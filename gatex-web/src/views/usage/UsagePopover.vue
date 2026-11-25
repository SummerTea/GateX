<template>
  <div ref="anchor" class="relative min-w-0" :class="block ? 'flex w-full' : 'inline-flex'">
    <slot name="trigger" :open="open" :toggle="toggle" />
    <Teleport to="body">
      <div
        v-if="open"
        ref="panel"
        role="dialog"
        :aria-label="label"
        class="fixed z-[60] rounded-lg border border-border bg-surface shadow-modal"
        :style="style"
        @keydown.esc.stop.prevent="close(true)"
      >
        <slot :close="close" />
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'

/**
 * A panel anchored under its trigger (teleported, so a clipping parent does not cut it): closes on Esc and on a
 * press outside. Unlike GxDropdown it leaves the keys alone, so inputs inside behave as inputs.
 */
const props = withDefaults(defineProps<{ label: string; align?: 'left' | 'right'; block?: boolean }>(), { align: 'left', block: false })
const emit = defineEmits<{ (e: 'open'): void }>()

const anchor = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const open = ref(false)
const style = ref<Record<string, string>>({})

function place(): void {
  const r = anchor.value?.getBoundingClientRect()
  if (!r) return
  const below = r.bottom + 4
  const width = panel.value?.offsetWidth ?? 0
  const left = props.align === 'right' ? Math.max(8, r.right - width) : Math.min(r.left, Math.max(8, window.innerWidth - width - 8))
  style.value = { top: `${below}px`, left: `${left}px` }
}

function toggle(): void {
  if (open.value) close(false)
  else {
    open.value = true
    emit('open')
    void nextTick(place)
  }
}

function close(refocus: boolean): void {
  open.value = false
  if (refocus) anchor.value?.querySelector<HTMLElement>('button, input')?.focus()
}

function onPointerDown(e: PointerEvent): void {
  const el = e.target
  if (!(el instanceof Node) || anchor.value?.contains(el) || panel.value?.contains(el)) return
  close(false)
}
const onViewport = () => place()

watch(open, (v) => {
  if (v) {
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('resize', onViewport)
    window.addEventListener('scroll', onViewport, true)
  } else detach()
})
function detach(): void {
  document.removeEventListener('pointerdown', onPointerDown, true)
  window.removeEventListener('resize', onViewport)
  window.removeEventListener('scroll', onViewport, true)
}
onBeforeUnmount(detach)

defineExpose({ close })
</script>

<template>
  <button
    type="button"
    role="menuitem"
    tabindex="-1"
    :disabled="disabled"
    :aria-disabled="disabled || undefined"
    :class="[
      'flex h-ctl w-full items-center gap-2 whitespace-nowrap px-3 text-left text-body transition-colors',
      'disabled:cursor-not-allowed disabled:opacity-50',
      danger ? 'text-danger-500 enabled:hover:bg-danger-50 focus:bg-danger-50' : 'text-fg enabled:hover:bg-canvas-hover focus:bg-canvas-hover',
      'outline-none'
    ]"
    @click="onClick"
  >
    <span v-if="$slots.icon" class="flex shrink-0 text-icon"><slot name="icon" /></span>
    <span class="min-w-0 flex-1 truncate"><slot /></span>
  </button>
</template>

<script setup lang="ts">
import { inject } from 'vue'
import { dropdownCloseKey } from './dropdownContext'

defineProps<{ danger?: boolean; disabled?: boolean }>()

const close = inject(dropdownCloseKey, null)

function onClick() {
  close?.()
}
</script>

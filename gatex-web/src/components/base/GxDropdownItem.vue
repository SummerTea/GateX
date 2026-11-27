<template>
  <button
    type="button"
    role="menuitem"
    tabindex="-1"
    :disabled="disabled"
    :aria-disabled="disabled || undefined"
    :class="[
      'flex min-h-ctl w-full items-center gap-2 whitespace-nowrap rounded px-3 py-[5px] text-left text-body transition-colors',
      'disabled:cursor-not-allowed disabled:text-ink-300',
      danger ? 'text-danger-500 enabled:hover:bg-danger-50 focus:bg-danger-50' : 'text-fg enabled:hover:bg-ink-100 focus:bg-ink-100',
      'outline-none'
    ]"
    @click="onClick"
  >
    <span v-if="$slots.icon" class="flex shrink-0 text-icon"><slot name="icon" /></span>
    <span class="min-w-0 flex-1">
      <span class="block truncate"><slot /></span>
      <span v-if="$slots.hint" class="block whitespace-normal py-0.5 text-caption text-fg-muted"><slot name="hint" /></span>
    </span>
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

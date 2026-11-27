<template>
  <button
    type="button"
    role="menuitem"
    tabindex="-1"
    :disabled="disabled"
    :aria-disabled="disabled || undefined"
    :class="['gx-menu-item transition-colors', danger && 'gx-menu-item-danger']"
    @click="onClick"
  >
    <span v-if="$slots.icon" class="flex shrink-0"><slot name="icon" /></span>
    <span class="min-w-0 flex-1">
      <span class="block truncate"><slot /></span>
      <span v-if="$slots.hint" class="block whitespace-normal py-0.5 text-caption text-description"><slot name="hint" /></span>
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

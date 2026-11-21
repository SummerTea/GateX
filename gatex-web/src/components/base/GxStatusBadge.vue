<template>
  <div class="flex items-center gap-1.5">
    <span :class="['inline-block h-2 w-2 rounded-full', dotClass]"></span>
    <span class="text-body text-fg">{{ label }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  status: string
  label: string
}>()

const dotClass = computed(() => {
  switch (props.status) {
    case 'active':
    case 'success':
      return 'bg-success-500'
    case 'disabled':
    case 'inactive':
    case 'warning':
      return 'bg-warning-500'
    case 'error':
    case 'danger':
      return 'bg-danger-500'
    default:
      return 'bg-ink-400'
  }
})
</script>

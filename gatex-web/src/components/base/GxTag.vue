<template>
  <span
    :class="[
      'inline-flex h-5 items-center gap-1 whitespace-nowrap rounded px-1.5 text-caption',
      toneClass
    ]"
  >
    <slot />
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger'

const props = withDefaults(defineProps<{ tone?: Tone }>(), { tone: 'neutral' })

const toneClass = computed(
  () =>
    ({
      neutral: 'bg-surface-2 text-fg-muted',
      brand: 'bg-brand-50 text-brand-600',
      success: 'bg-success-50 text-success-700',
      warning: 'bg-warning-50 text-warning-700',
      danger: 'bg-danger-50 text-danger-700'
    })[props.tone]
)
</script>

<template>
  <span
    :class="['gx-tag', toneClass]"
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
      // antd Tag: the default (faint fill, hairline) and the status presets (colour text, -50 fill, -200 border)
      neutral: 'bg-[rgba(0,0,0,0.02)] border-border text-fg',
      brand: 'bg-brand-50 border-brand-200 text-brand-500',
      success: 'bg-success-50 border-success-200 text-success-500',
      warning: 'bg-warning-50 border-warning-200 text-warning-500',
      danger: 'bg-danger-50 border-danger-200 text-danger-500'
    })[props.tone]
)
</script>

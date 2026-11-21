<template>
  <button
    :type="type"
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
    :class="[
      'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded text-body transition-colors',
      'disabled:cursor-not-allowed disabled:opacity-50',
      sizeClass,
      variantClass
    ]"
  >
    <GxSpinner v-if="loading" size="sm" color="current" />
    <slot v-else name="icon" />
    <slot />
  </button>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import GxSpinner from './GxSpinner.vue'

type Variant = 'primary' | 'default' | 'danger' | 'text' | 'link'
type Size = 'sm' | 'md' | 'lg'

const props = withDefaults(
  defineProps<{
    variant?: Variant
    size?: Size
    loading?: boolean
    disabled?: boolean
    type?: 'button' | 'submit' | 'reset'
  }>(),
  { variant: 'default', size: 'md', loading: false, disabled: false, type: 'button' }
)

const sizeClass = computed(() => {
  if (props.variant === 'link') return ''
  return { sm: 'h-ctl-sm px-2', md: 'h-ctl px-3', lg: 'h-ctl-lg px-4' }[props.size]
})

const variantClass = computed(
  () =>
    ({
      primary: 'bg-brand-500 text-white enabled:hover:bg-brand-600 enabled:active:bg-brand-700',
      default: 'border border-border-strong bg-surface text-fg enabled:hover:bg-canvas-hover',
      danger: 'bg-danger-500 text-white enabled:hover:bg-danger-600 enabled:active:bg-danger-700',
      text: 'text-fg enabled:hover:bg-canvas-hover',
      link: 'text-brand-500 enabled:hover:text-brand-600 enabled:hover:underline'
    })[props.variant]
)
</script>

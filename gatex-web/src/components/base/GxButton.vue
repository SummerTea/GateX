<template>
  <button
    :type="type"
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
    :class="['gx-btn', variantClass, sizeClass, iconOnly && 'gx-btn-icon-only', danger && 'gx-btn-dangerous']"
  >
    <span v-if="loading" class="gx-btn-icon inline-flex"><GxSpinner size="sm" color="current" /></span>
    <span v-else-if="$slots.icon" class="gx-btn-icon inline-flex"><slot name="icon" /></span>
    <slot />
  </button>
</template>

<script setup lang="ts">
import { computed, useSlots } from 'vue'
import GxSpinner from './GxSpinner.vue'

/**
 * A button with the look of AIStack's antd Button (theme/tokens.ts): 24 / 30 / 40px, 4px corners, the white default
 * with a hairline border and a faint shadow, brand primary, red danger, a minimal text button and a link.
 */
type Variant = 'primary' | 'default' | 'danger' | 'text' | 'link' | 'filled'
type Size = 'sm' | 'md' | 'lg'

const props = withDefaults(
  defineProps<{
    variant?: Variant
    size?: Size
    loading?: boolean
    disabled?: boolean
    /** antd `danger` on a default button: the red outline (a destructive row action). */
    danger?: boolean
    type?: 'button' | 'submit' | 'reset'
  }>(),
  { variant: 'default', size: 'md', loading: false, disabled: false, danger: false, type: 'button' }
)

const slots = useSlots()
const iconOnly = computed(() => !slots.default && (!!slots.icon || props.loading))

const sizeClass = computed(() => {
  if (props.variant === 'link') return ''
  return { sm: 'gx-btn-sm', md: 'gx-btn-md', lg: 'gx-btn-lg' }[props.size]
})

const variantClass = computed(
  () =>
    ({
      primary: 'gx-btn-primary',
      default: 'gx-btn-default',
      danger: 'gx-btn-danger',
      text: 'gx-btn-text',
      link: 'gx-btn-link',
      filled: 'gx-btn-filled'
    })[props.variant]
)
</script>

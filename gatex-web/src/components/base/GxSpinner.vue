<template>
  <span :class="['gx-spinner', sizeClass, colorClass]" role="status" :aria-label="t('common.loading')">
    <span class="sr-only">{{ t('common.loading') }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

type SpinnerSize = 'sm' | 'md' | 'lg'
type SpinnerColor = 'brand' | 'muted' | 'white' | 'current'

const props = withDefaults(defineProps<{ size?: SpinnerSize; color?: SpinnerColor }>(), {
  size: 'md',
  color: 'brand'
})

const sizeClass = computed(() => ({ sm: 'h-3.5 w-3.5 border-2', md: 'h-5 w-5 border-2', lg: 'h-8 w-8 border-[3px]' })[props.size])

const colorClass = computed(
  () => ({ brand: 'text-brand-500', muted: 'text-fg-muted', white: 'text-white', current: '' })[props.color]
)
</script>

<style scoped>
.gx-spinner {
  display: inline-block;
  border-radius: 9999px;
  border-style: solid;
  border-color: currentColor;
  border-right-color: transparent;
  animation: gx-spin 0.75s linear infinite;
}

@keyframes gx-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>

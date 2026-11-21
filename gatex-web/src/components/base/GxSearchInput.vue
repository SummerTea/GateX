<template>
  <div class="relative w-full">
    <div class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-2.5 text-icon">
      <GxIcon name="search" />
    </div>
    <input
      v-model="searchValue"
      type="text"
      class="h-ctl w-full rounded border border-border-strong bg-surface pl-8 pr-2.5 text-body text-fg outline-none transition-colors placeholder:text-fg-muted focus:border-brand-500 focus-visible:outline-none"
      :placeholder="placeholder ?? t('common.searchEllipsis')"
    />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'

const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    modelValue: string
    placeholder?: string
    debounceMs?: number
  }>(),
  { debounceMs: 300 }
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'search', value: string): void
}>()

const debouncedEmitSearch = useDebounceFn((value: string) => {
  emit('search', value)
}, props.debounceMs)

const searchValue = computed({
  get: () => props.modelValue,
  set: (value: string) => {
    emit('update:modelValue', value)
    debouncedEmitSearch(value)
  }
})
</script>

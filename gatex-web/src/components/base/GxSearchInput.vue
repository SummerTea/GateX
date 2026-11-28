<template>
  <div class="relative w-full">
    <div class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-[12px] text-tertiary">
      <GxIcon name="magnifier" />
    </div>
    <input
      :id="id"
      v-model="searchValue"
      type="text"
      class="gx-input h-ctl pl-[28px] pr-[11px]"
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
    /** On the input itself (a QueryField's label points at it); other attributes stay on the wrapper. */
    id?: string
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

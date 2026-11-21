<template>
  <button
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :disabled="disabled"
    :class="[
      'relative inline-flex h-4 w-8 shrink-0 cursor-pointer items-center rounded-full transition-colors',
      'disabled:cursor-not-allowed disabled:opacity-50',
      modelValue ? 'bg-brand-500' : 'bg-ink-300'
    ]"
    @click="toggle"
  >
    <span
      :class="[
        'pointer-events-none inline-block h-3 w-3 rounded-full bg-white transition-transform',
        modelValue ? 'translate-x-[18px]' : 'translate-x-0.5'
      ]"
    />
  </button>
</template>

<script setup lang="ts">
const props = defineProps<{
  modelValue: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
}>()

function toggle() {
  emit('update:modelValue', !props.modelValue)
}
</script>

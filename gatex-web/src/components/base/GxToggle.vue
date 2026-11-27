<template>
  <button
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :disabled="disabled"
    :class="[
      // antd Switch (AIStack: on brand-500 / hover brand-600, off rgba(gray3, 0.3)): 44 x 22, an 18px knob
      'relative inline-flex h-[22px] w-11 min-w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors',
      'disabled:cursor-not-allowed disabled:opacity-[0.65]',
      modelValue ? 'bg-brand-500 enabled:hover:bg-brand-600' : 'bg-[rgba(143,153,168,0.3)] enabled:hover:bg-[rgba(143,153,168,0.45)]'
    ]"
    @click="toggle"
  >
    <span
      :class="[
        'pointer-events-none inline-block h-[18px] w-[18px] rounded-full bg-white shadow-[0_2px_4px_0_rgba(0,35,11,0.2)] transition-transform',
        modelValue ? 'translate-x-6' : 'translate-x-0.5'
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

<template>
  <div class="w-full">
    <label v-if="label" :for="id" class="mb-1 block text-body text-fg">
      {{ label }}
      <span v-if="required" class="text-danger-500">*</span>
    </label>
    <textarea
      :id="id"
      ref="textAreaRef"
      :value="modelValue"
      :disabled="disabled"
      :required="required"
      :placeholder="placeholderText"
      :readonly="readonly"
      :rows="rows"
      :class="[
        'min-h-[80px] w-full resize-y rounded border bg-surface px-2.5 py-1.5 text-body text-fg outline-none transition-colors placeholder:text-fg-muted',
        'focus:border-brand-500 focus-visible:outline-none',
        error ? 'border-danger-500 focus:border-danger-500' : 'border-border-strong',
        disabled ? 'cursor-not-allowed bg-surface-2 opacity-60' : ''
      ]"
      @input="onInput"
      @change="$emit('change', ($event.target as HTMLTextAreaElement).value)"
      @blur="$emit('blur', $event)"
      @focus="$emit('focus', $event)"
    ></textarea>
    <p v-if="error" class="mt-1 text-caption text-danger-500">{{ error }}</p>
    <p v-else-if="hint" class="mt-1 text-caption text-fg-muted">{{ hint }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

interface Props {
  modelValue: string | null | undefined
  label?: string
  placeholder?: string
  disabled?: boolean
  required?: boolean
  readonly?: boolean
  error?: string
  hint?: string
  id?: string
  rows?: number | string
}

const props = withDefaults(defineProps<Props>(), {
  disabled: false,
  required: false,
  readonly: false,
  rows: 3
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'change', value: string): void
  (e: 'blur', event: FocusEvent): void
  (e: 'focus', event: FocusEvent): void
}>()

const textAreaRef = ref<HTMLTextAreaElement | null>(null)
const placeholderText = computed(() => props.placeholder || '')

const onInput = (event: Event) => {
  emit('update:modelValue', (event.target as HTMLTextAreaElement).value)
}

defineExpose({
  focus: () => textAreaRef.value?.focus(),
  select: () => textAreaRef.value?.select()
})
</script>

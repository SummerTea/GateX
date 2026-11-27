<template>
  <div class="w-full">
    <label v-if="label" :for="id" class="mb-2 block text-body text-fg">
      <span v-if="required" class="mr-1 text-danger-500" aria-hidden="true">*</span>{{ label }}
    </label>
    <textarea
      :id="id"
      ref="textAreaRef"
      :value="modelValue"
      :disabled="disabled"
      :required="required"
      :placeholder="placeholderText"
      :readonly="readonly"
      :aria-invalid="error ? 'true' : undefined"
      :rows="rows"
      :class="[
        'gx-input min-h-[80px] resize-y px-[11px] py-[4px]'
      ]"
      @input="onInput"
      @change="$emit('change', ($event.target as HTMLTextAreaElement).value)"
      @blur="$emit('blur', $event)"
      @focus="$emit('focus', $event)"
    ></textarea>
    <p v-if="error" class="mt-1 text-body text-danger-500">{{ error }}</p>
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

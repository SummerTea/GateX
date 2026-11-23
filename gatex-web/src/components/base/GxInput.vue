<template>
  <div class="w-full" :class="$attrs.class" :style="($attrs.style as StyleValue)">
    <label v-if="label" :for="inputId" class="mb-1 block text-body text-fg">
      {{ label }}
      <span v-if="required" class="text-danger-500">*</span>
    </label>
    <div class="relative">
      <div
        v-if="$slots.prefix"
        class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-2.5 text-icon"
      >
        <slot name="prefix"></slot>
      </div>

      <input
        v-bind="inputAttrs"
        :id="inputId"
        ref="inputRef"
        :name="name"
        :inputmode="inputmode"
        :type="type"
        :value="modelValue"
        :disabled="disabled"
        :required="required"
        :placeholder="placeholderText"
        :autocomplete="autocomplete"
        :readonly="readonly"
        :aria-invalid="error ? 'true' : undefined"
        :aria-describedby="error || hint ? `${inputId}-desc` : undefined"
        :class="[
          size === 'lg' ? 'h-ctl-lg' : 'h-ctl',
          'w-full rounded border bg-surface px-2.5 text-body text-fg outline-none transition-colors placeholder:text-fg-muted',
          'focus:border-brand-500 focus-visible:outline-none',
          error ? 'border-danger-500 focus:border-danger-500' : 'border-border-strong',
          $slots.prefix ? 'pl-8' : '',
          $slots.suffix ? 'pr-8' : '',
          disabled ? 'cursor-not-allowed bg-surface-2 opacity-60' : ''
        ]"
        @input="onInput"
        @change="$emit('change', ($event.target as HTMLInputElement).value)"
        @blur="$emit('blur', $event)"
        @focus="$emit('focus', $event)"
        @keyup.enter="$emit('enter', $event)"
      />

      <div v-if="$slots.suffix" class="absolute inset-y-0 right-0 flex items-center pr-2.5 text-icon">
        <slot name="suffix"></slot>
      </div>
    </div>
    <p v-if="error" :id="`${inputId}-desc`" class="mt-1 text-caption text-danger-500">{{ error }}</p>
    <p v-else-if="hint" :id="`${inputId}-desc`" class="mt-1 text-caption text-fg-muted">{{ hint }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useAttrs, useId, type StyleValue } from 'vue'

// `class` and `style` stay on the wrapper; every other attribute (maxlength, min, max, step,
// data-*, listeners) belongs to the real <input>.
defineOptions({ inheritAttrs: false })

interface Props {
  modelValue: string | number | null | undefined
  type?: string
  /** `lg` = the sign-in pages' 40px field. */
  size?: 'md' | 'lg'
  label?: string
  placeholder?: string
  disabled?: boolean
  required?: boolean
  readonly?: boolean
  error?: string
  hint?: string
  /** Defaults to a generated id, so the label is always bound to the input. */
  id?: string
  name?: string
  autocomplete?: string
  inputmode?: 'none' | 'text' | 'decimal' | 'numeric' | 'tel' | 'search' | 'email' | 'url'
}

const props = withDefaults(defineProps<Props>(), {
  type: 'text',
  size: 'md',
  disabled: false,
  required: false,
  readonly: false
})

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'change', value: string): void
  (e: 'blur', event: FocusEvent): void
  (e: 'focus', event: FocusEvent): void
  (e: 'enter', event: KeyboardEvent): void
}>()

const attrs = useAttrs()
const inputAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs
  return rest
})
const generatedId = useId()
const inputId = computed(() => props.id || `gx-input-${generatedId}`)
const inputRef = ref<HTMLInputElement | null>(null)
const placeholderText = computed(() => props.placeholder || '')

const onInput = (event: Event) => {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

defineExpose({
  focus: () => inputRef.value?.focus(),
  select: () => inputRef.value?.select()
})
</script>

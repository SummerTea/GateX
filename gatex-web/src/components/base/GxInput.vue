<template>
  <div class="w-full" :class="$attrs.class" :style="($attrs.style as StyleValue)">
    <label v-if="label" :for="inputId" class="mb-2 block text-body text-fg">
      <span v-if="required" class="mr-1 text-danger-500" aria-hidden="true">*</span>{{ label }}
    </label>
    <div class="relative">
      <div
        v-if="$slots.prefix"
        class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-[11px] text-ink-400"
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
          'gx-input px-[11px]',
          $slots.prefix ? 'pl-[30px]' : '',
          $slots.suffix ? 'pr-8' : ''
        ]"
        @input="onInput"
        @change="$emit('change', ($event.target as HTMLInputElement).value)"
        @blur="$emit('blur', $event)"
        @focus="$emit('focus', $event)"
        @keyup.enter="$emit('enter', $event)"
      />

      <div v-if="$slots.suffix" class="absolute inset-y-0 right-0 flex items-center pr-[11px] text-ink-400">
        <slot name="suffix"></slot>
      </div>
    </div>
    <p v-if="error" :id="`${inputId}-desc`" class="mt-1 text-body text-danger-500">{{ error }}</p>
    <p v-else-if="hint" :id="`${inputId}-desc`" class="mt-1 text-caption text-fg-muted">{{ hint }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, ref, useAttrs, useId, type StyleValue } from 'vue'
import { fieldLabelKey } from './internal/fieldLabel'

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
// Inside a filter row (no caption): the filter's name stands in when the input has no placeholder of its own.
const fieldLabel = inject(fieldLabelKey, null)
const placeholderText = computed(() => props.placeholder || fieldLabel?.value || '')

const onInput = (event: Event) => {
  emit('update:modelValue', (event.target as HTMLInputElement).value)
}

defineExpose({
  focus: () => inputRef.value?.focus(),
  select: () => inputRef.value?.select()
})
</script>

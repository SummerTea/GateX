<template>
  <div class="w-full" :class="$attrs.class" :style="($attrs.style as StyleValue)">
    <label v-if="label" :for="inputId" class="gx-form-label">
      <span v-if="required" class="mr-1 text-danger-500" aria-hidden="true">*</span>{{ label }}
    </label>
    <div class="gx-input-wrap relative">
      <div
        v-if="$slots.prefix"
        class="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-[12px] text-tertiary"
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
        :data-empty="dateLike && !modelValue ? 'true' : undefined"
        :class="[
          size === 'lg' ? 'h-ctl-lg' : 'h-ctl',
          'gx-input px-[11px]',
          // antd affix wrapper: 1px border + 11px padding, the 13px prefix, 4px gap → the text starts 29px in
          $slots.prefix ? 'pl-[28px]' : '',
          $slots.suffix || numberHandler ? 'pr-8' : ''
        ]"
        @input="onInput"
        @change="$emit('change', ($event.target as HTMLInputElement).value)"
        @blur="$emit('blur', $event)"
        @focus="$emit('focus', $event)"
        @keyup.enter="$emit('enter', $event)"
      />

      <!-- antd InputNumber: the up / down handlers on the right, shown while the field is hovered or focused -->
      <div v-if="numberHandler" class="gx-input-number-handler" aria-hidden="true" data-test="input-number-handler">
        <button type="button" tabindex="-1" @mousedown.prevent @click="step(1)"><GxIcon name="chevronUp" size="10px" /></button>
        <button type="button" tabindex="-1" @mousedown.prevent @click="step(-1)"><GxIcon name="chevronDown" size="10px" /></button>
      </div>

      <div v-if="$slots.suffix" class="absolute inset-y-0 right-0 flex items-center pr-[11px] text-tertiary">
        <slot name="suffix"></slot>
      </div>
    </div>
    <p v-if="error" :id="`${inputId}-desc`" class="gx-form-error">{{ error }}</p>
    <p v-else-if="hint" :id="`${inputId}-desc`" class="gx-form-help">{{ hint }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, ref, useAttrs, useId, type StyleValue } from 'vue'
import { GxIcon } from '@/components/icons'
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

/** antd DatePicker: an empty date field shows its parts in the placeholder colour (styles/components.css). */
const dateLike = computed(() => props.type === 'date' || props.type === 'datetime-local')
const numberHandler = computed(() => props.type === 'number' && !props.disabled && !props.readonly)

/** One step up or down (the input's own step / min / max), as typing would: an input event. */
function step(dir: 1 | -1) {
  const el = inputRef.value
  if (!el) return
  try {
    if (dir > 0) el.stepUp()
    else el.stepDown()
  } catch {
    return
  }
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

defineExpose({
  focus: () => inputRef.value?.focus(),
  select: () => inputRef.value?.select()
})
</script>

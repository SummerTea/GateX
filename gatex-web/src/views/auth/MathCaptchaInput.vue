<template>
  <div class="flex gap-3" data-test="math-captcha">
    <input
      :id="id"
      :value="modelValue"
      inputmode="numeric"
      autocomplete="off"
      maxlength="3"
      :placeholder="t('auth.captchaPlaceholder')"
      :aria-invalid="error ? 'true' : undefined"
      :disabled="disabled"
      :class="[
        'h-ctl-lg min-w-0 flex-1 rounded border bg-surface px-2.5 text-body text-fg outline-none transition-colors placeholder:text-fg-muted focus:border-brand-500',
        error ? 'border-danger-500' : 'border-border-strong',
        disabled ? 'cursor-not-allowed bg-surface-2 opacity-60' : ''
      ]"
      data-test="captcha-answer"
      @input="onInput"
      @keyup.enter="emit('enter')"
    />
    <!-- The question is a picture; a click on it asks for another one. -->
    <button
      type="button"
      class="flex h-ctl-lg w-[163px] shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-white transition-colors hover:border-border-strong disabled:cursor-wait"
      :disabled="loading || refreshDisabled"
      :aria-label="t('auth.captchaRefresh')"
      :title="t('auth.captchaRefresh')"
      :aria-busy="loading || undefined"
      data-test="captcha-refresh"
      @click="emit('refresh')"
    >
      <span v-if="loading" class="text-caption text-fg-muted" data-test="captcha-loading">{{ t('auth.captchaLoadingShort') }}</span>
      <img v-else-if="image" :src="image" :alt="t('auth.captchaImage')" class="h-full w-full object-contain" data-test="captcha-image" />
      <GxIcon v-else name="refresh" size="18px" class="text-icon" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'

/**
 * 算术验证码: the answer (digits only, at most three) next to the question as a picture (163 x 40, the 260 x 64 of the service). Nothing is
 * asked of the server here: the page owns the question and its refresh.
 */
defineProps<{
  id: string
  modelValue: string
  /** The question's picture (a URL or data URI); null = none yet (the refresh icon is shown). */
  image: string | null
  loading?: boolean
  /** The picture cannot be changed now (an attempt with it is in flight). */
  refreshDisabled?: boolean
  error?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{ (e: 'update:modelValue', v: string): void; (e: 'refresh'): void; (e: 'enter'): void }>()
const { t } = useI18n()

function onInput(ev: Event): void {
  const el = ev.target as HTMLInputElement
  const clean = el.value.replace(/\D/g, '').slice(0, 3)
  // What was typed that is not a digit is dropped from the field itself, not only from the model.
  if (el.value !== clean) el.value = clean
  emit('update:modelValue', clean)
}
</script>

<template>
  <GxModal :show="show" :title="t('billing.subs.extendTitle', { name })" size="sm" @close="requestClose">
    <form id="sub-extend-form" novalidate @submit.prevent="submit">
      <div class="gx-form-item">
        <fieldset class="flex gap-4" data-test="extend-direction">
          <label class="gx-check-label">
            <input v-model="direction" type="radio" value="extend" class="gx-radio" />{{ t('billing.subs.extendDirection.extend') }}
          </label>
          <label :class="['flex items-center gap-1.5 text-body', lapsed ? 'text-fg-muted' : 'text-fg']" :title="lapsed ? t('billing.subs.shortenExpired') : undefined">
            <input v-model="direction" type="radio" value="shorten" class="gx-radio" :disabled="lapsed" data-test="extend-shorten" />{{ t('billing.subs.extendDirection.shorten') }}
          </label>
        </fieldset>
        <p v-if="lapsed" class="mt-1 text-caption text-fg-muted" data-test="extend-lapsed">{{ t('billing.subs.shortenExpired') }}</p>
      </div>
      <div class="gx-form-item">
        <GxInput id="sub-extend-days" v-model="days" type="text" inputmode="numeric" :label="t('billing.subs.days')" :error="errors.days" required autocomplete="off" />
        <p v-if="preview" class="mt-1 text-caption tabular-nums text-fg-muted" data-test="extend-preview">{{ t('billing.subs.newExpiry', { date: preview }) }}</p>
      </div>
      <p v-if="errors.form" class="gx-form-error" data-test="extend-error">{{ errors.form }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="sub-extend-form" variant="primary" :loading="submitting" data-test="extend-save">{{ t('billing.subs.extendConfirm') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { extendSubscription, type AdminSubscription } from '@/api/subscriptions'
import { GxButton, GxInput, GxModal, useToast } from '@/components/base'
import { formatDateTime } from '@/components/house'
import { adjustedExpiry, isLapsed, newKey } from './subscriptionHelpers'

/**
 * 延期: extend or shorten the term by whole days. The server counts an expired subscription from now (and
 * refuses to shorten it), a running one from its expiry, and refuses a result that is not in the future. The
 * call carries an Idempotency-Key: one per open dialog, kept for a retry of the same days, fresh for other days.
 */
const props = defineProps<{ show: boolean; sub: AdminSubscription | null; name: string }>()
const emit = defineEmits<{ (e: 'close', dirty: boolean): void; (e: 'done'): void }>()
const { t } = useI18n()
const toast = useToast()

const direction = ref<'extend' | 'shorten'>('extend')
const days = ref('30')
const submitting = ref(false)
const errors = reactive<Record<string, string>>({})
let key = newKey()
let lastSignature = ''

const lapsed = computed(() => !!props.sub && isLapsed(props.sub))
const signed = computed(() => {
  const n = Number(days.value.trim())
  return /^\d+$/.test(days.value.trim()) && n >= 1 && n <= 36500 ? (direction.value === 'shorten' ? -n : n) : null
})
const preview = computed(() => (props.sub && signed.value !== null ? formatDateTime(adjustedExpiry(props.sub.expires_at, signed.value).toISOString()) : ''))

watch(
  () => props.show,
  (open) => {
    if (!open) return
    for (const k of Object.keys(errors)) delete errors[k]
    direction.value = 'extend'
    days.value = '30'
    key = newKey()
    lastSignature = ''
    dirty = false
  },
  { immediate: true }
)

let dirty = false
function requestClose(): void {
  if (submitting.value) return
  emit('close', dirty)
}

async function submit(): Promise<void> {
  if (submitting.value || !props.sub) return
  for (const k of Object.keys(errors)) delete errors[k]
  if (signed.value === null) {
    errors.days = t('billing.subs.daysInvalid')
    return
  }
  const signature = `${props.sub.id}|${signed.value}`
  if (lastSignature && signature !== lastSignature) key = newKey()
  lastSignature = signature
  submitting.value = true
  try {
    await extendSubscription(props.sub.id, signed.value, key)
    toast.success(t('billing.subs.extended'))
    emit('done')
  } catch (e) {
    errors.form = errorMessage(e)
    // A failure with no answer to count on may still have been applied: closing the dialog reads the list again.
    dirty = true
  } finally {
    submitting.value = false
  }
}
</script>

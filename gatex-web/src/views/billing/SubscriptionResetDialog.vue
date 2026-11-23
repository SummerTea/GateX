<template>
  <GxModal :show="show" :title="t('billing.subs.resetTitle', { name })" size="sm" @close="requestClose">
    <form id="sub-reset-form" class="space-y-3" novalidate @submit.prevent="submit">
      <fieldset class="space-y-2" data-test="reset-windows">
        <legend class="mb-1 text-body text-fg">{{ t('billing.subs.resetWindows') }}</legend>
        <label v-for="w in WINDOWS" :key="w" class="flex items-center gap-2 text-body text-fg">
          <input v-model="picked[w]" type="checkbox" class="h-3.5 w-3.5 rounded border-border-strong accent-brand-500" :data-test="`reset-${w}`" />
          {{ t(`billing.window.${w}`) }}
          <span class="tabular-nums text-caption text-fg-muted">{{ usedText(w) }}</span>
        </label>
      </fieldset>
      <p class="text-caption text-fg-muted">{{ t('billing.subs.resetWarn') }}</p>
      <p v-if="error" class="text-caption text-danger-500" data-test="reset-error">{{ error }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="sub-reset-form" variant="danger" :loading="submitting" :disabled="none" :title="none ? t('billing.subs.resetNone') : undefined" data-test="reset-save">{{ t('billing.subs.resetConfirm') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { resetSubscriptionQuota, type AdminSubscription } from '@/api/subscriptions'
import { GxButton, GxModal, useToast } from '@/components/base'
import { formatMoney } from '@/components/house'

/**
 * 重置用量: zero the used amount of the chosen periods (day, week, month). Nothing can bring it back, and
 * at least one period must be chosen (the button says so while none is).
 */
const props = defineProps<{ show: boolean; sub: AdminSubscription | null; name: string }>()
const emit = defineEmits<{ (e: 'close', dirty: boolean): void; (e: 'done'): void }>()
const { t } = useI18n()
const toast = useToast()

const WINDOWS = ['daily', 'weekly', 'monthly'] as const
const picked = reactive({ daily: false, weekly: false, monthly: false })
const submitting = ref(false)
const error = ref('')
const none = computed(() => !picked.daily && !picked.weekly && !picked.monthly)

const used = (w: (typeof WINDOWS)[number]): number => props.sub?.[`${w}_usage_usd`] ?? 0
const usedText = (w: (typeof WINDOWS)[number]): string => formatMoney(used(w), 2)

watch(
  () => props.show,
  (open) => {
    if (!open) return
    error.value = ''
    dirty = false
    // The periods that have something to clear start ticked.
    for (const w of WINDOWS) picked[w] = used(w) > 0
  },
  { immediate: true }
)

let dirty = false
function requestClose(): void {
  if (submitting.value) return
  emit('close', dirty)
}

async function submit(): Promise<void> {
  if (submitting.value || !props.sub || none.value) return
  submitting.value = true
  error.value = ''
  try {
    await resetSubscriptionQuota(props.sub.id, { daily: picked.daily, weekly: picked.weekly, monthly: picked.monthly })
    toast.success(t('billing.subs.resetDone'))
    emit('done')
  } catch (e) {
    error.value = errorMessage(e)
    dirty = true
  } finally {
    submitting.value = false
  }
}
</script>

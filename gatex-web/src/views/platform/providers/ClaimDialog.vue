<template>
  <GxModal :show="show" :title="t('platform.providers.claim.title', { name: account?.name ?? '' })" size="sm" @close="emit('close')">
    <form id="claim-form" class="space-y-3" novalidate @submit.prevent="submit">
      <div>
        <label for="claim-preset" class="mb-1 block text-body text-fg">{{ t('platform.providers.onboard.preset') }}</label>
        <GxSelect id="claim-preset" v-model="preset" :options="options" searchable data-test="claim-preset" />
      </div>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="emit('close')">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="claim-form" variant="primary" :loading="submitting" :disabled="submitting || !preset" data-test="claim-confirm">{{ t('platform.providers.claim.action') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { claimProvider, type ProviderItem } from '@/api/providers'
import { GxButton, GxModal, GxSelect, useToast } from '@/components/base'
import { guessPreset, presetOf, VENDOR_PRESETS } from './presets'

/**
 * 纳管: an external API key account becomes a vendor; its concrete model mapping keys become its models. The preset
 * offered first is the one the account most likely came from (its Base URL, else its account mode).
 */
const props = defineProps<{ show: boolean; account: ProviderItem | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'claimed', item: ProviderItem): void }>()
const { t } = useI18n()
const toast = useToast()

const preset = ref('')
const submitting = ref(false)

const options = computed(() => VENDOR_PRESETS.filter((p) => p.platform === props.account?.platform).map((p) => ({ value: p.id, label: p.label })))

watch(
  () => [props.show, props.account?.id] as const,
  ([open]) => {
    const a = props.account
    if (!open || !a) return
    const str = (v: unknown): string => (typeof v === 'string' ? v : '')
    preset.value = guessPreset(a.platform, str(a.credentials?.base_url), str(a.credentials?.account_mode))?.id ?? ''
  },
  { immediate: true }
)

async function submit(): Promise<void> {
  const a = props.account
  if (!a || !preset.value || submitting.value) return
  submitting.value = true
  try {
    const item = await claimProvider(a.id, { vendor: preset.value, vendor_name: presetOf(preset.value)?.label ?? '' })
    toast.success(t('platform.providers.claim.done'))
    emit('claimed', item)
  } catch (e) {
    toast.error(errorMessage(e))
  } finally {
    submitting.value = false
  }
}
</script>

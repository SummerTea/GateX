<template>
  <GxDrawer :show="show" :title="t('platform.providers.form.editTitle', { name: editing?.name ?? '' })" size="md" :close-on-click-outside="false" @close="requestClose">
    <form v-if="editing" id="external-form" class="space-y-5 p-4" novalidate autocomplete="off" @submit.prevent="submit">
      <section class="space-y-2" data-test="ext-readonly">
        <span class="block text-body font-medium text-fg">{{ t('platform.providers.form.credentials') }}</span>
        <KeyValue :items="facts" label-width="96px">
          <template #value-models>
            <div v-if="editing.provider.models.length" class="flex flex-wrap gap-1">
              <GxTag v-for="m in editing.provider.models" :key="m.code" :title="m.upstream !== m.code ? m.upstream : undefined">{{ m.code }}</GxTag>
            </div>
            <span v-else class="text-fg-muted">-</span>
          </template>
        </KeyValue>
      </section>

      <section class="space-y-4 border-t border-border pt-4">
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <GxInput id="ext-priority" v-model="form.priority" :label="t('platform.providers.form.priority')" :error="msg('priority')" inputmode="numeric" required data-test="ext-priority" />
          <GxInput id="ext-concurrency" v-model="form.concurrency" :label="t('platform.providers.form.concurrency')" :error="msg('concurrency')" inputmode="numeric" required data-test="ext-concurrency" />
          <GxInput id="ext-load-factor" v-model="form.load_factor" :label="t('platform.providers.form.loadFactor')" :error="msg('load_factor')" inputmode="numeric" data-test="ext-load-factor" />
          <ProxySelect id="ext-proxy" v-model="form.proxy_id" />
        </div>
      </section>
    </form>

    <template #footer>
      <GxButton :disabled="submitting" data-test="ext-cancel" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="external-form" variant="primary" :loading="submitting" :disabled="submitting" data-test="ext-save">{{ t('common.save') }}</GxButton>
    </template>
  </GxDrawer>

  <GxConfirmDialog
    :show="confirmDiscard"
    :title="t('house.form.unsavedTitle')"
    :message="t('house.form.unsavedMessage')"
    :confirm-text="t('house.form.discard')"
    :cancel-text="t('house.form.keepEditing')"
    danger
    @confirm="discard"
    @cancel="confirmDiscard = false"
  />
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorKey, errorMessage } from '@/api/errors'
import { updateProvider, type ProviderItem } from '@/api/providers'
import type { ApiError } from '@/api/types'
import { GxButton, GxConfirmDialog, GxDrawer, GxInput, GxTag, useToast } from '@/components/base'
import { KeyValue } from '@/components/house'
import { platformName, typeName } from './labels'
import { scheduleFrom, scheduleUpdate, validateSchedule, type FormErrors, type ScheduleForm } from './onboardForm'
import ProxySelect from './ProxySelect.vue'

/** An external account (added outside GateX): its credentials and models are shown, only scheduling (proxy included) is edited. */
const props = defineProps<{ show: boolean; editing: ProviderItem | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', item: ProviderItem): void }>()
const { t } = useI18n()
const toast = useToast()

const form = reactive<ScheduleForm>({ priority: '', concurrency: '', load_factor: '', proxy_id: 0 })
let initial = ''
const errors = ref<FormErrors>({})
const submitting = ref(false)
const confirmDiscard = ref(false)

const facts = computed(() => {
  const p = props.editing
  if (!p) return []
  return [
    { key: 'platform', label: t('platform.providers.filter.platform'), value: `${platformName(p.platform)} · ${typeName(p.type)}` },
    { key: 'base_url', label: t('platform.providers.onboard.baseUrl'), value: String(p.credentials?.base_url ?? '') || '-' },
    { key: 'models', label: t('platform.providers.onboard.models'), value: '' }
  ]
})

const snapshot = (): string => JSON.stringify(form)

watch(
  () => [props.show, props.editing?.id] as const,
  ([open]) => {
    if (!open || !props.editing) return
    Object.assign(form, scheduleFrom(props.editing))
    initial = snapshot()
    errors.value = {}
  },
  { immediate: true }
)

const msg = (field: string): string | undefined => {
  const key = errors.value[field]
  return key ? t(`platform.providers.onboard.error.${key}`) : undefined
}

async function submit(): Promise<void> {
  const p = props.editing
  if (!p || submitting.value) return
  const e = validateSchedule(form)
  if (Object.keys(e).length) {
    errors.value = e
    return
  }
  if (snapshot() === initial) {
    emit('close')
    return
  }
  submitting.value = true
  try {
    const item = await updateProvider(p.id, scheduleUpdate(form))
    toast.success(t('platform.providers.toast.saved'))
    emit('saved', item)
    emit('close')
  } catch (err) {
    const field = ((err as ApiError).data as { field?: string } | undefined)?.field ?? ''
    if (errorKey(err) === 'GATEX_PROVIDER_INVALID' && ['priority', 'concurrency', 'load_factor'].includes(field)) errors.value = { [field]: 'server' }
    else toast.error(errorMessage(err))
  } finally {
    submitting.value = false
  }
}

function requestClose(): void {
  if (submitting.value) return
  if (snapshot() !== initial) confirmDiscard.value = true
  else emit('close')
}

function discard(): void {
  confirmDiscard.value = false
  emit('close')
}
</script>

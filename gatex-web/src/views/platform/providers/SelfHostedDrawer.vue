<template>
  <GxDrawer :show="show" :title="current ? t('platform.providers.form.editTitle', { name: current.name }) : t('platform.providers.onboard.selfHostedTitle')" size="md" :close-on-click-outside="false" @close="requestClose">
    <form id="self-hosted-form" class="space-y-5 p-4" novalidate autocomplete="off" @submit.prevent="submit">
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <GxInput id="sh-name" v-model="form.name" :label="t('platform.providers.onboard.modelName')" :error="msg('name')" required maxlength="100" data-test="sh-name" />
        <GxInput id="sh-upstream" :model-value="form.model.upstream" :label="t('platform.providers.onboard.upstream')" :error="msg('models.0.upstream')" placeholder="Qwen/Qwen3-32B" required maxlength="200" data-test="sh-upstream" @update:model-value="onUpstream" />
        <GxInput id="sh-code" :model-value="form.model.code" :label="t('platform.providers.onboard.code')" :error="msg('models.0.code')" required maxlength="128" data-test="sh-code" @update:model-value="onCode" />
        <div>
          <label for="sh-platform" class="mb-1 block text-body text-fg">{{ t('platform.providers.onboard.protocol') }} <span class="text-danger-500">*</span></label>
          <GxSelect id="sh-platform" v-model="form.platform" :options="protocolOptions" :searchable="false" :disabled="!!current" />
        </div>
        <GxInput id="sh-base-url" v-model="form.base_url" class="sm:col-span-2" :label="t('platform.providers.onboard.baseUrl')" :error="msg('base_url')" placeholder="http://10.0.0.5:8000/v1" required maxlength="500" data-test="sh-base-url" />
        <GxInput
          id="sh-api-key"
          v-model="form.api_key"
          class="sm:col-span-2"
          type="password"
          autocomplete="new-password"
          :label="t('platform.providers.form.apiKey')"
          :placeholder="current ? t('platform.providers.form.apiKeyKeep') : undefined"
          :error="msg('api_key')"
          :required="!current"
          maxlength="2000"
          data-test="sh-api-key"
        />
        <div>
          <label for="sh-type" class="mb-1 block text-body text-fg">{{ t('catalogAdmin.form.modelType') }}</label>
          <GxSelect id="sh-type" v-model="form.model.model_type" :options="typeOptions" :searchable="false" />
        </div>
        <GxInput id="sh-context" v-model="form.model.context_window" :label="t('catalogAdmin.form.contextWindow')" :error="msg('models.0.context_window')" inputmode="numeric" placeholder="32768" data-test="sh-context" />
        <GxInput id="sh-concurrency" v-model="form.concurrency" :label="t('platform.providers.form.concurrency')" :error="msg('concurrency')" inputmode="numeric" required data-test="sh-concurrency" />
        <GxInput id="sh-metrics" v-model="form.metrics_url" :label="t('platform.providers.onboard.metricsUrl')" :error="msg('metrics_url')" placeholder="http://10.0.0.5:8000/metrics" maxlength="500" data-test="sh-metrics" />
      </div>

      <ConnectionTest v-if="current" :key="current.id" :account-id="current.id" :models="current.provider.models.map((m) => m.code)" :needs-recovery="current.provider.needs_recovery" @changed="onChanged" />
    </form>

    <template #footer>
      <GxButton :disabled="submitting" data-test="sh-cancel" @click="requestClose">{{ created ? t('common.close') : t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="self-hosted-form" variant="primary" :loading="submitting" :disabled="submitting" data-test="sh-save">{{ t('common.save') }}</GxButton>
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
import { createProvider, MODEL_TYPES, SELF_HOSTED_PLATFORMS, updateProvider, type ProviderItem } from '@/api/providers'
import type { ApiError } from '@/api/types'
import { GxButton, GxConfirmDialog, GxDrawer, GxInput, GxSelect, useToast } from '@/components/base'
import ConnectionTest from './ConnectionTest.vue'
import { blankSelfHosted, selfHostedCreate, selfHostedFrom, selfHostedUpdate, validateSelfHosted, type FormErrors, type SelfHostedForm } from './onboardForm'
import { codeOf } from './presets'

/**
 * 私有化部署: one model served by one OpenAI-, Anthropic- or Gemini-compatible endpoint. One screen: fill, save,
 * then test the saved account here (upstream's test runs against the stored account). A new account joins no
 * group, so saving it before the test affects no traffic.
 */
const props = defineProps<{ show: boolean; editing: ProviderItem | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', item: ProviderItem): void }>()
const { t } = useI18n()
const toast = useToast()

const form = reactive<SelfHostedForm>(blankSelfHosted())
let initial = ''
const current = ref<ProviderItem | null>(null)
/** Created in this drawer: the footer says 关闭, the account exists already. */
const created = ref(false)
const errors = ref<FormErrors>({})
const submitting = ref(false)
const confirmDiscard = ref(false)

const protocolOptions = computed(() => SELF_HOSTED_PLATFORMS.map((p) => ({ value: p, label: t(`platform.providers.onboard.protocolName.${p}`) })))
const typeOptions = computed(() => MODEL_TYPES.map((m) => ({ value: m, label: t(`catalogAdmin.modelType.${m}`) })))

/** Fields a server refusal can be shown on; any other refusal is a toast. */
const SHOWN = ['name', 'models.0.upstream', 'models.0.code', 'base_url', 'api_key', 'models.0.context_window', 'concurrency', 'metrics_url']

const snapshot = (): string => JSON.stringify(form)

function reset(next: SelfHostedForm): void {
  Object.assign(form, next)
  initial = snapshot()
  errors.value = {}
  confirmDiscard.value = false
}

watch(
  () => [props.show, props.editing?.id] as const,
  ([open]) => {
    if (!open) return
    current.value = props.editing
    created.value = false
    reset(props.editing ? selfHostedFrom(props.editing) : blankSelfHosted())
  },
  { immediate: true }
)

// The errors go away as soon as the form changes (sync: a change and a save in the same tick keep the save's errors).
watch(
  () => snapshot(),
  () => {
    if (Object.keys(errors.value).length) errors.value = {}
  },
  { flush: 'sync' }
)

function onUpstream(v: string): void {
  form.model.upstream = v
  if (!form.model.codeTouched) form.model.code = codeOf(v)
}

function onCode(v: string): void {
  form.model.code = v
  form.model.codeTouched = true
}

const msg = (field: string): string | undefined => {
  const key = errors.value[field]
  return key ? t(`platform.providers.onboard.error.${key}`) : undefined
}

function onChanged(item: ProviderItem): void {
  current.value = item
  emit('saved', item)
}

async function submit(): Promise<void> {
  if (submitting.value) return
  const e = validateSelfHosted(form, !!current.value)
  if (Object.keys(e).length) {
    errors.value = e
    return
  }
  submitting.value = true
  try {
    if (current.value) {
      const item = await updateProvider(current.value.id, selfHostedUpdate(form))
      toast.success(t('platform.providers.toast.saved'))
      emit('saved', item)
      if (created.value) {
        current.value = item
        reset(selfHostedFrom(item))
      } else emit('close')
    } else {
      const item = await createProvider(selfHostedCreate(form))
      toast.success(t('platform.providers.onboard.createdTest'))
      current.value = item
      created.value = true
      reset(selfHostedFrom(item))
      emit('saved', item)
    }
  } catch (err) {
    const field = ((err as ApiError).data as { field?: string } | undefined)?.field ?? ''
    if (errorKey(err) === 'GATEX_PROVIDER_INVALID' && SHOWN.includes(field)) errors.value = { [field]: 'server' }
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

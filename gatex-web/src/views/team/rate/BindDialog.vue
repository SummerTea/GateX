<template>
  <GxModal :show="show" :title="rebind ? t('rate.rebindTitle', { name: targetName(rebind) }) : t('rate.bindTitle')" size="md" @close="emit('close')">
    <form id="rate-bind-form" class="space-y-4" novalidate data-test="rate-bind-form" @submit.prevent="submit">
      <template v-if="!rebind">
        <Segmented v-model="type" :options="typeOptions" :label="t('rate.col.type')" />
        <div>
          <MemberSelect v-if="type === 'member'" id="rate-bind-member" v-model="memberNative" :root-id="rootId" :placeholder="t('rate.pickMember')" :aria-label="t('rate.target.member')" :error="tried && !targetId" @select="(m) => (memberId = m?.id ?? null)" />
          <KeySelect v-else id="rate-bind-key" v-model="keyId" :root-id="rootId" :placeholder="t('rate.pickKey')" :aria-label="t('rate.target.api_key')" :error="tried && !targetId" />
          <p v-if="tried && !targetId" class="mt-1 text-caption text-danger-500">{{ t('rate.targetRequired') }}</p>
        </div>
      </template>
      <div>
        <label for="rate-bind-policy" class="mb-1 block text-body text-fg">{{ t('rate.col.policyName') }}</label>
        <GxSelect id="rate-bind-policy" v-model="chosenPolicy" :options="policyOptions" :placeholder="t('rate.pickPolicy')" :aria-label="t('rate.col.policyName')" :error="tried && !chosenPolicy" />
        <p v-if="tried && !chosenPolicy" class="mt-1 text-caption text-danger-500">{{ t('rate.policyRequired') }}</p>
      </div>
      <p v-if="current" class="text-caption text-fg-muted" data-test="rate-bind-current">{{ current }}</p>
      <p v-if="formError" class="text-caption text-danger-500" data-test="rate-bind-error">{{ formError }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="emit('close')">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="rate-bind-form" variant="primary" :loading="submitting" data-test="rate-bind-save">{{ t('rate.bind') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { effectiveRateLimits, putRateBinding, type RateBinding, type RatePolicy, type RateTargetType } from '@/api/ratePolicies'
import { errorMessage } from '@/api/errors'
import { GxButton, GxModal, GxSelect, useToast } from '@/components/base'
import { Segmented } from '@/components/house'
import MemberSelect from '@/views/billing/MemberSelect.vue'
import KeySelect from './KeySelect.vue'
import { targetName } from './target'

/**
 * Bind a member row or an API key to a policy, replacing its binding if it has one. `rebind` changes the policy
 * of an existing binding; `policyId` preselects a policy.
 */
const props = defineProps<{ show: boolean; policies: RatePolicy[]; rootId: number | null; rebind: RateBinding | null; policyId: number | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved'): void }>()
const { t } = useI18n()
const toast = useToast()

const type = ref<RateTargetType>('member')
const memberNative = ref<number | null>(null)
const memberId = ref<number | null>(null)
const keyId = ref<number | null>(null)
const chosenPolicy = ref<number | null>(null)
const tried = ref(false)
const submitting = ref(false)
const formError = ref('')
const current = ref('')

const typeOptions = computed(() => (['member', 'api_key'] as const).map((v) => ({ value: v, label: t(`rate.target.${v}`) })))
const policyOptions = computed(() => props.policies.map((p) => ({ value: p.id, label: p.is_default ? `${p.name}（${t('rate.defaultTag')}）` : p.name })))
const targetType = computed<RateTargetType>(() => props.rebind?.target_type ?? type.value)
const targetId = computed<number | null>(() => props.rebind?.target_id ?? (type.value === 'member' ? memberId.value : keyId.value))

watch(
  () => props.show,
  (open) => {
    if (!open) return
    type.value = props.rebind?.target_type ?? 'member'
    memberNative.value = memberId.value = keyId.value = null
    chosenPolicy.value = props.rebind?.policy_id ?? props.policyId
    tried.value = false
    formError.value = ''
    current.value = ''
  },
  { immediate: true }
)
watch(type, () => {
  memberNative.value = memberId.value = keyId.value = null
})

/** What applies to the chosen target now, so the administrator sees what the binding replaces. */
let controller: AbortController | null = null
watch([() => props.show, targetType, targetId], async ([open, typ, id]) => {
  controller?.abort()
  current.value = ''
  if (!open || !id) return
  const mine = (controller = new AbortController())
  try {
    const res = await effectiveRateLimits({ type: typ, id }, mine.signal)
    const s = typ === 'member' ? res.member : res.api_key
    if (mine.signal.aborted || !s) return
    current.value = !s.policy ? t('rate.currentNone') : s.source === 'default' ? t('rate.currentDefault', { name: s.policy.name }) : t('rate.current', { name: s.policy.name })
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    current.value = ''
  }
})
onBeforeUnmount(() => controller?.abort())

async function submit(): Promise<void> {
  tried.value = true
  if (submitting.value || !targetId.value || !chosenPolicy.value) return
  submitting.value = true
  formError.value = ''
  try {
    await putRateBinding({ target_type: targetType.value, target_id: targetId.value, policy_id: chosenPolicy.value })
    toast.success(t('rate.bound'))
    emit('saved')
  } catch (e) {
    formError.value = errorMessage(e)
  } finally {
    submitting.value = false
  }
}
</script>

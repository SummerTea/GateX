<template>
  <GxModal :show="show" :title="mode === 'mint' ? t('team.balance.mintTitle', { name: label }) : t('team.balance.title', { name: label })" size="md" @close="requestClose">
    <form id="balance-form" class="space-y-4" novalidate @submit.prevent="submit">
      <div v-if="mode === 'transfer'" class="space-y-1 rounded bg-canvas px-3 py-2 text-body">
        <div class="flex items-center justify-between" data-test="own-balance">
          <span class="text-fg-muted">{{ t('team.balance.own') }}</span>
          <span v-if="ownError" class="text-danger-500">{{ ownError }}</span>
          <span v-else-if="own === null" class="text-fg-muted">…</span>
          <span v-else class="font-medium tabular-nums text-fg">{{ formatMoney(own, 2) }}</span>
        </div>
        <div class="flex items-center justify-between" data-test="dialog-member-balance">
          <span class="text-fg-muted">{{ t('team.balance.member') }}</span>
          <span class="font-medium tabular-nums text-fg">{{ memberBalance == null ? '-' : formatMoney(memberBalance, 2) }}</span>
        </div>
      </div>
      <p v-if="unknown" class="rounded border border-warning-500 bg-warning-50 px-3 py-2 text-caption text-fg" data-test="balance-unknown">{{ t('team.balance.unknown') }}</p>
      <fieldset v-if="mode === 'transfer'" class="flex gap-4" data-test="direction">
        <label class="flex items-center gap-1.5 text-body text-fg">
          <input v-model="direction" type="radio" value="grant" class="accent-brand-500" />{{ t('team.balance.grant') }}
        </label>
        <label class="flex items-center gap-1.5 text-body text-fg">
          <input v-model="direction" type="radio" value="reclaim" class="accent-brand-500" />{{ t('team.balance.reclaim') }}
        </label>
      </fieldset>
      <GxInput id="balance-amount" v-model="amount" type="text" inputmode="decimal" :label="t('team.balance.amount')" :hint="t('team.balance.amountHint')" :error="errors.amount" required autocomplete="off" />
      <GxInput id="balance-notes" v-model="notes" :label="t('team.balance.notes')" :error="errors.notes" maxlength="500" autocomplete="off" />
      <p v-if="errors.form" class="text-caption text-danger-500" data-test="balance-error">{{ errors.form }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="balance-form" variant="primary" :loading="submitting" data-test="balance-save">{{ t('team.balance.confirm') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { mintBalance, ownBalance, transferBalance } from '@/api/team'
import { errorMessage } from '@/api/errors'
import { GxButton, GxInput, GxModal, useToast } from '@/components/base'
import { formatMoney } from '@/components/house'

const props = defineProps<{ show: boolean; mode: 'transfer' | 'mint'; memberId: number | null; label: string; memberBalance?: number | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'done'): void }>()
const { t } = useI18n()
const toast = useToast()

const direction = ref<'grant' | 'reclaim'>('grant')
const amount = ref('')
const notes = ref('')
const submitting = ref(false)
const own = ref<number | null>(null)
const ownError = ref('')
const errors = reactive<Record<string, string>>({})
/** The last submission ended without an answer: it may have been applied. */
const unknown = ref(false)

const newKey = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`)
/** One key per dialog open, reused when the same submission is retried; changed parameters get a fresh key. */
let key = newKey()
let lastSignature = ''

interface Pending {
  key: string
  signature: string
  amount: string
  notes: string
  direction: 'grant' | 'reclaim'
}
/**
 * Submissions whose outcome is unknown (timeout, dropped connection, 5xx), per member and mode. Reopening the
 * dialog for the same member resumes the same Idempotency-Key, so a retry can never move the money twice.
 */
const pendingSubmissions = new Map<string, Pending>()
const pendingKey = () => `${props.mode}:${props.memberId}`

// 8 decimals at most (the ledger precision), > 0 and <= 1e9 (balanceReq).
const AMOUNT = /^\d+(\.\d{1,8})?$/

watch(
  () => props.show,
  async (open) => {
    if (!open) return
    for (const k of Object.keys(errors)) delete errors[k]
    direction.value = 'grant'
    amount.value = ''
    notes.value = ''
    key = newKey()
    lastSignature = ''
    unknown.value = false
    const resumed = pendingSubmissions.get(pendingKey())
    if (resumed) {
      key = resumed.key
      lastSignature = resumed.signature
      amount.value = resumed.amount
      notes.value = resumed.notes
      direction.value = resumed.direction
      unknown.value = true
    }
    own.value = null
    ownError.value = ''
    setTimeout(() => document.getElementById('balance-amount')?.focus(), 0)
    if (props.mode === 'transfer') {
      try {
        own.value = await ownBalance()
      } catch (e) {
        ownError.value = errorMessage(e)
      }
    }
  },
  { immediate: true }
)

function requestClose() {
  if (!submitting.value) emit('close')
}

async function submit() {
  if (submitting.value || props.memberId === null) return
  for (const k of Object.keys(errors)) delete errors[k]
  const raw = amount.value.trim()
  const value = Number(raw)
  if (!AMOUNT.test(raw)) errors.amount = t('team.balance.amountInvalid')
  else if (!(value > 0)) errors.amount = t('team.balance.amountPositive')
  else if (value > 1e9) errors.amount = t('team.balance.amountMax')
  else if (props.mode === 'transfer' && direction.value === 'reclaim' && props.memberBalance != null && value > props.memberBalance) errors.amount = t('team.balance.exceedsMember')
  if (notes.value.length > 500) errors.notes = t('team.balance.notesTooLong')
  if (Object.keys(errors).length) {
    document.getElementById(errors.amount ? 'balance-amount' : 'balance-notes')?.focus()
    return
  }
  const body = { amount: value, notes: notes.value.trim() || undefined }
  const signature = `${props.mode}|${direction.value}|${value}|${notes.value.trim()}`
  if (lastSignature && signature !== lastSignature) key = newKey()
  lastSignature = signature
  submitting.value = true
  try {
    if (props.mode === 'mint') await mintBalance(props.memberId, body, key)
    else await transferBalance(props.memberId, { ...body, direction: direction.value }, key)
    pendingSubmissions.delete(pendingKey())
    toast.success(props.mode === 'mint' ? t('team.toast.minted') : direction.value === 'grant' ? t('team.toast.granted') : t('team.toast.reclaimed'))
    emit('done')
  } catch (e) {
    const status = (e as { status?: number }).status ?? 0
    if (status === 0 || status >= 500) {
      // No answer, or a server failure: the movement may have happened. Keep the key and the values for a retry.
      pendingSubmissions.set(pendingKey(), { key, signature, amount: amount.value, notes: notes.value, direction: direction.value })
      unknown.value = true
      errors.form = errorMessage(e)
    } else {
      pendingSubmissions.delete(pendingKey())
      unknown.value = false
      errors.form = errorMessage(e)
    }
  } finally {
    submitting.value = false
  }
}
</script>

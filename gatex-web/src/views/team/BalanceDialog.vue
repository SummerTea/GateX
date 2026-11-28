<template>
  <GxModal :show="show" :title="title" size="md" @close="requestClose">
    <form id="balance-form" class="space-y-4" novalidate @submit.prevent="submit">
      <!-- 用户管理: a person has one upstream account per membership; the administrator says which one the money goes to / comes from. -->
      <GxAlert v-if="picking && accounts.length === 0" type="warning" data-test="balance-no-account">{{ t('team.balance.noLiveAccount') }}</GxAlert>
      <div v-else-if="picking" class="gx-form-item" data-test="balance-account-field">
        <label for="balance-account" class="gx-form-label"><span class="mr-1 text-danger-500" aria-hidden="true">*</span>{{ t('team.balance.account') }}</label>
        <GxSelect
          id="balance-account"
          :model-value="picked"
          :options="accountOptions"
          :placeholder="t('team.balance.accountPlaceholder')"
          :aria-label="t('team.balance.account')"
          aria-describedby="balance-account-desc"
          :searchable="false"
          :error="!!errors.account"
          data-test="balance-account"
          @update:model-value="onPick"
        >
          <template #option="{ option }">
            <span class="select-option-label">{{ option.label }}</span>
            <span class="shrink-0 tabular-nums text-fg-muted" data-test="balance-account-balance">{{ formatMoney(Number(option.balance), 4) }}</span>
          </template>
        </GxSelect>
        <p v-if="errors.account" id="balance-account-desc" class="gx-form-error" data-test="balance-account-error">{{ errors.account }}</p>
        <p v-else id="balance-account-desc" class="gx-form-help">{{ t('team.balance.accountHelp') }}</p>
      </div>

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
      <!-- mint / deduct (sub2api 充值 / 退款): the account's balance now and once the amount is applied. Four decimals, as the tables show balances. -->
      <div v-else-if="!noAccount" class="space-y-1 rounded bg-canvas px-3 py-2 text-body" data-test="balance-preview">
        <div class="flex items-center justify-between" data-test="balance-current">
          <span class="text-fg-muted">{{ t('team.balance.current') }}</span>
          <span class="font-medium tabular-nums text-fg">{{ targetBalance == null ? '-' : formatMoney(targetBalance, 4) }}</span>
        </div>
        <div class="flex items-center justify-between" data-test="balance-after">
          <span class="text-fg-muted">{{ t('team.balance.after') }}</span>
          <span :class="['font-medium tabular-nums', after !== null && after < 0 ? 'text-danger-500' : 'text-fg']">{{ after === null ? '-' : formatMoney(after, 4) }}</span>
        </div>
      </div>

      <GxAlert v-if="unknown" type="warning" data-test="balance-unknown">{{ unknownText }}</GxAlert>
      <fieldset v-if="mode === 'transfer'" class="gx-form-item flex gap-4" data-test="direction">
        <label class="gx-check-label">
          <input v-model="direction" type="radio" value="grant" class="gx-radio" />{{ t('team.balance.grant') }}
        </label>
        <label class="gx-check-label">
          <input v-model="direction" type="radio" value="reclaim" class="gx-radio" />{{ t('team.balance.reclaim') }}
        </label>
      </fieldset>
      <div class="gx-form-item">
        <label for="balance-amount" class="gx-form-label"><span class="mr-1 text-danger-500" aria-hidden="true">*</span>{{ t('team.balance.amount') }}</label>
        <div class="flex items-start gap-2">
          <GxInput id="balance-amount" v-model="amount" class="min-w-0 flex-1" type="text" inputmode="decimal" :hint="t('team.balance.amountHint')" :error="amountError" :disabled="noAccount" required autocomplete="off" />
          <!-- sub2api 退款「全部」: the whole balance of the account, to the ledger's 8 decimals -->
          <GxButton v-if="mode === 'deduct'" :disabled="noAccount || !(targetBalance != null && targetBalance > 0)" data-test="balance-all" @click="fillAll">{{ t('team.balance.all') }}</GxButton>
        </div>
      </div>
      <GxInput id="balance-notes" v-model="notes" class="gx-form-item" :label="t('team.balance.notes')" :error="errors.notes" :disabled="noAccount" maxlength="500" autocomplete="off" />
      <p v-if="mode === 'deduct'" class="text-caption text-fg-muted" data-test="balance-deduct-note">{{ t('team.balance.deductNote') }}</p>
      <p v-if="errors.form" class="gx-form-error" data-test="balance-error">{{ errors.form }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="balance-form" :variant="mode === 'deduct' ? 'danger' : 'primary'" :disabled="noAccount" :loading="submitting" data-test="balance-save">{{ t('team.balance.confirm') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { deductBalance, mintBalance, ownBalance, transferBalance } from '@/api/team'
import { errorMessage } from '@/api/errors'
import type { MemberView } from '@/api/types'
import { GxAlert, GxButton, GxInput, GxModal, GxSelect, useToast } from '@/components/base'
import { formatMoney } from '@/components/house'

/**
 * Money on one member row (one upstream account):
 *  - transfer: a team administrator moves their own balance to the member (grant) or back (reclaim);
 *  - mint: a platform administrator creates balance on the member (发放额度, or 充值 with `topUp`);
 *  - deduct: a platform administrator takes balance off the member (扣减余额); the money leaves the system.
 * Every submission carries an Idempotency-Key; an unknown outcome keeps the key for the retry.
 */
const props = defineProps<{
  show: boolean
  mode: 'transfer' | 'mint' | 'deduct'
  memberId: number | null
  label: string
  memberBalance?: number | null
  /**
   * A person's memberships (用户管理): the administrator picks the account. Only active memberships are offered
   * (the server refuses the others); a single one is preselected. When given, `memberId` / `memberBalance` are not used.
   */
  memberships?: MemberView[] | null
  /** Mint worded as 充值 (用户管理) instead of 发放额度. */
  topUp?: boolean
}>()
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
/** The membership picked in the account field (person mode). */
const picked = ref<number | null>(null)

const picking = computed(() => !!props.memberships)
/** teamsvc requireLive: only an active membership takes a mint or a deduct. */
const accounts = computed(() => (props.memberships ?? []).filter((m) => m.status === 'active'))
const noAccount = computed(() => picking.value && accounts.value.length === 0)
const accountOptions = computed(() => accounts.value.map((m) => ({ value: m.id, label: `${m.team.name}（${m.team.code}）`, balance: m.balance })))
const targetId = computed(() => (picking.value ? picked.value : props.memberId))
const targetBalance = computed<number | null>(() => (picking.value ? (accounts.value.find((m) => m.id === picked.value)?.balance ?? null) : (props.memberBalance ?? null)))

const title = computed(() => {
  const name = props.label
  if (props.mode === 'deduct') return t('team.balance.deductTitle', { name })
  if (props.mode === 'mint') return props.topUp ? t('team.balance.topUpTitle', { name }) : t('team.balance.mintTitle', { name })
  return t('team.balance.title', { name })
})
const unknownText = computed(() => (props.mode === 'mint' ? t('team.balance.unknownMint') : props.mode === 'deduct' ? t('team.balance.unknownDeduct') : t('team.balance.unknown')))

// 8 decimals at most (the ledger precision), > 0 and <= 1e9 (balanceReq).
const AMOUNT = /^\d+(\.\d{1,8})?$/

/** The typed amount when it is a valid one, else null. */
const parsed = computed<number | null>(() => {
  const raw = amount.value.trim()
  return AMOUNT.test(raw) && Number(raw) > 0 ? Number(raw) : null
})
/** The balance once the amount is applied (mint adds, deduct takes off), rounded to the ledger's 8 decimals. */
const after = computed<number | null>(() => {
  if (targetBalance.value === null || parsed.value === null || props.mode === 'transfer') return null
  return +(targetBalance.value + (props.mode === 'deduct' ? -parsed.value : parsed.value)).toFixed(8)
})
/** A deduct cannot take more than the account holds (the server answers 409 GATEX_MEMBER_BALANCE_INSUFFICIENT). */
const nothingToDeduct = computed(() => props.mode === 'deduct' && targetId.value !== null && targetBalance.value !== null && targetBalance.value <= 0)
const exceeds = computed(() => props.mode === 'deduct' && parsed.value !== null && targetBalance.value !== null && parsed.value > targetBalance.value)
const amountError = computed(() => errors.amount || (nothingToDeduct.value ? t('team.balance.noBalance') : exceeds.value ? t('team.balance.exceedsBalance') : ''))

const newKey = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`)
/** One key per dialog open, reused when the same submission is retried; changed parameters (or another account) get a fresh key. */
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
 * dialog for the same member (or picking that account again) resumes the same Idempotency-Key, so a retry can
 * never move the money twice.
 */
const pendingSubmissions = new Map<string, Pending>()
const pendingKey = (id: number | null) => `${props.mode}:${id}`

/** Loads the unknown submission of this account, if there is one. */
function resume(id: number | null): boolean {
  const p = id === null ? undefined : pendingSubmissions.get(pendingKey(id))
  if (!p) return false
  key = p.key
  lastSignature = p.signature
  amount.value = p.amount
  notes.value = p.notes
  direction.value = p.direction
  unknown.value = true
  return true
}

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
    // An account with a submission of unknown outcome comes first; else the only one there is.
    picked.value = picking.value ? (accounts.value.find((m) => pendingSubmissions.has(pendingKey(m.id)))?.id ?? (accounts.value.length === 1 ? accounts.value[0].id : null)) : null
    resume(targetId.value)
    own.value = null
    ownError.value = ''
    setTimeout(() => document.getElementById(picking.value && picked.value === null && accounts.value.length > 0 ? 'balance-account' : 'balance-amount')?.focus(), 0)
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

// A new amount drops the error the last submission left on it (sync: before a submit in the same tick).
watch(amount, () => void delete errors.amount, { flush: 'sync' })

function onPick(value: unknown) {
  picked.value = typeof value === 'number' ? value : null
  delete errors.account
  delete errors.form
  // The warning is about the account it was sent to: another account starts clean (and gets its own key).
  if (!resume(picked.value)) unknown.value = false
}

/** The whole balance, never rounded above it (a deduct of more than the balance is refused). */
function fillAll() {
  const b = targetBalance.value
  if (b === null || !(b > 0)) return
  let v = Number(b.toFixed(8))
  if (v > b) v = Number((v - 1e-8).toFixed(8))
  amount.value = v.toFixed(8).replace(/\.?0+$/, '')
  document.getElementById('balance-amount')?.focus()
}

function requestClose() {
  if (!submitting.value) emit('close')
}

async function submit() {
  if (submitting.value || noAccount.value) return
  for (const k of Object.keys(errors)) delete errors[k]
  const id = targetId.value
  if (picking.value && id === null) errors.account = t('team.balance.accountRequired')
  const raw = amount.value.trim()
  const value = Number(raw)
  if (!AMOUNT.test(raw)) errors.amount = t('team.balance.amountInvalid')
  else if (!(value > 0)) errors.amount = t('team.balance.amountPositive')
  else if (value > 1e9) errors.amount = t('team.balance.amountMax')
  else if (props.mode === 'transfer' && direction.value === 'reclaim' && props.memberBalance != null && value > props.memberBalance) errors.amount = t('team.balance.exceedsMember')
  else if (props.mode === 'deduct' && targetBalance.value !== null && value > targetBalance.value) errors.amount = targetBalance.value <= 0 ? t('team.balance.noBalance') : t('team.balance.exceedsBalance')
  if (notes.value.length > 500) errors.notes = t('team.balance.notesTooLong')
  if (Object.keys(errors).length || id === null) {
    document.getElementById(errors.account ? 'balance-account' : errors.amount ? 'balance-amount' : 'balance-notes')?.focus()
    return
  }
  const body = { amount: value, notes: notes.value.trim() || undefined }
  const signature = `${props.mode}|${id}|${direction.value}|${value}|${notes.value.trim()}`
  if (lastSignature && signature !== lastSignature) key = newKey()
  lastSignature = signature
  submitting.value = true
  try {
    if (props.mode === 'mint') await mintBalance(id, body, key)
    else if (props.mode === 'deduct') await deductBalance(id, body, key)
    else await transferBalance(id, { ...body, direction: direction.value }, key)
    pendingSubmissions.delete(pendingKey(id))
    toast.success(
      props.mode === 'mint'
        ? props.topUp
          ? t('team.toast.toppedUp')
          : t('team.toast.minted')
        : props.mode === 'deduct'
          ? t('team.toast.deducted')
          : direction.value === 'grant'
            ? t('team.toast.granted')
            : t('team.toast.reclaimed')
    )
    emit('done')
  } catch (e) {
    const status = (e as { status?: number }).status ?? 0
    if (status === 0 || status >= 500) {
      // No answer, or a server failure: the movement may have happened. Keep the key and the values for a retry.
      pendingSubmissions.set(pendingKey(id), { key, signature, amount: amount.value, notes: notes.value, direction: direction.value })
      unknown.value = true
      errors.form = errorMessage(e)
    } else {
      pendingSubmissions.delete(pendingKey(id))
      unknown.value = false
      errors.form = errorMessage(e)
    }
  } finally {
    submitting.value = false
  }
}
</script>

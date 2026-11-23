<template>
  <GxModal :show="show" :title="t('billing.subs.assign')" size="md" @close="requestClose">
    <form id="sub-assign-form" class="space-y-4" novalidate @submit.prevent="submit">
      <div class="flex min-w-0 flex-col gap-1" data-test="assign-member">
        <label for="sub-assign-member" class="text-body text-fg">{{ t('billing.subs.member') }}</label>
        <MemberSelect id="sub-assign-member" v-model="member" :root-id="rootId" :placeholder="t('billing.subs.pickMember')" :aria-label="t('billing.subs.member')" :error="!!errors.member" @select="(m) => (row = m)" />
        <p v-if="errors.member" class="text-caption text-danger-500">{{ errors.member }}</p>
      </div>
      <div class="flex min-w-0 flex-col gap-1" data-test="assign-group">
        <label for="sub-assign-group" class="text-body text-fg">{{ t('billing.subs.group') }}</label>
        <GxSelect id="sub-assign-group" v-model="group" :options="groupOptions" :searchable="false" :placeholder="t('billing.subs.pickGroup')" :aria-label="t('billing.subs.group')" :disabled="groups.length === 0" :error="!!errors.group" />
        <p v-if="errors.group" class="text-caption text-danger-500">{{ errors.group }}</p>
      </div>
      <p v-if="groups.length === 0" class="text-caption text-fg-muted" data-test="assign-no-groups">{{ t('billing.subs.groupNone') }}</p>
      <p v-else-if="selectedGroup" class="text-caption tabular-nums text-fg-muted" data-test="assign-group-limits">{{ t('billing.subs.groupUnits', limits) }}</p>
      <p v-if="notGranted" class="rounded border border-warning-500 bg-warning-50 px-3 py-2 text-caption text-fg" data-test="assign-not-granted">{{ t('billing.subs.notGranted') }}</p>
      <p v-else-if="grantsFailed" class="text-caption text-fg-muted" data-test="assign-grants-failed">{{ t('billing.subs.grantsFailed') }}</p>
      <GxInput id="sub-assign-days" v-model="days" type="text" inputmode="numeric" :label="t('billing.subs.validity')" :error="errors.days" required autocomplete="off" />
      <GxInput id="sub-assign-notes" v-model="notes" :label="t('billing.subs.notes')" :error="errors.notes" maxlength="500" autocomplete="off" />
      <p v-if="errors.form" class="text-caption text-danger-500" data-test="assign-error">{{ errors.form }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="sub-assign-form" variant="primary" :loading="submitting" data-test="assign-save">{{ t('billing.subs.assignConfirm') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { assignSubscription, type AdminGroup } from '@/api/subscriptions'
import { getTeamGroups } from '@/api/team'
import type { MemberView } from '@/api/types'
import { GxButton, GxInput, GxModal, GxSelect, useToast } from '@/components/base'
import MemberSelect from './MemberSelect.vue'
import { groupLimitsParts } from './subscriptionHelpers'

/**
 * 分配订阅: one member row (a person in a team), one subscription group, a term in days and a note. The server
 * assigns idempotently per member and group: an expired subscription is renewed from now, a running one with
 * the same term and note is returned as it is, one with another term or note is a conflict (extend it instead).
 * Subscription groups are not limited by the team's group grants, so a group the team does not hold is said
 * out loud (it does not stop the assignment).
 */
const props = defineProps<{ show: boolean; rootId: number | null; groups: AdminGroup[] }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'done'): void }>()
const { t } = useI18n()
const toast = useToast()

const member = ref<number | null>(null)
const row = ref<MemberView | null>(null)
const group = ref<number | null>(null)
const days = ref('30')
const notes = ref('')
const submitting = ref(false)
const errors = reactive<Record<string, string>>({})
const granted = ref<number[] | null>(null)
const grantsFailed = ref(false)

const groupOptions = computed(() => props.groups.map((g) => ({ value: g.id, label: g.name })))
const selectedGroup = computed(() => props.groups.find((g) => g.id === group.value) ?? null)
const limits = computed(() => (selectedGroup.value ? groupLimitsParts(selectedGroup.value, t('billing.subs.unlimited')) : { daily: '', weekly: '', monthly: '' }))
const notGranted = computed(() => !!group.value && !!row.value && granted.value !== null && !granted.value.includes(group.value))

const clear = () => {
  for (const k of Object.keys(errors)) delete errors[k]
}

watch(
  () => props.show,
  (open) => {
    if (!open) return
    clear()
    member.value = null
    row.value = null
    group.value = props.groups.length === 1 ? props.groups[0].id : null
    days.value = '30'
    notes.value = ''
    granted.value = null
    grantsFailed.value = false
  },
  { immediate: true }
)

/** The grants of the team of the chosen row (one read per team and open dialog). */
const grantCache = new Map<number, number[] | null>()
let token = 0
watch(
  () => row.value?.team_id ?? null,
  async (teamId) => {
    granted.value = null
    grantsFailed.value = false
    if (teamId === null) return
    const mine = ++token
    if (!grantCache.has(teamId)) {
      try {
        grantCache.set(teamId, (await getTeamGroups(teamId)).map((g) => g.group_id))
      } catch {
        grantCache.set(teamId, null)
      }
    }
    if (mine !== token) return
    granted.value = grantCache.get(teamId) ?? null
    grantsFailed.value = granted.value === null
  }
)

function requestClose(): void {
  if (!submitting.value) emit('close')
}

async function submit(): Promise<void> {
  if (submitting.value) return
  clear()
  if (member.value === null) errors.member = t('billing.subs.pickMember')
  if (group.value === null) errors.group = t('billing.subs.pickGroup')
  const n = Number(days.value.trim())
  if (!/^\d+$/.test(days.value.trim()) || n < 1 || n > 36500) errors.days = t('billing.subs.validityInvalid')
  if (notes.value.length > 500) errors.notes = t('billing.subs.notesTooLong')
  if (Object.keys(errors).length) return
  submitting.value = true
  const startedAt = Date.now()
  try {
    const sub = await assignSubscription({ user_id: member.value!, group_id: group.value!, validity_days: n, ...(notes.value.trim() ? { notes: notes.value.trim() } : {}) })
    toast.success(Date.parse(sub.created_at) >= startedAt - 5000 ? t('billing.subs.assigned') : t('billing.subs.renewed'))
    emit('done')
  } catch (e) {
    errors.form = errorMessage(e)
  } finally {
    submitting.value = false
  }
}
</script>

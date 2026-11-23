<template>
  <GxModal :show="show" :title="t('billing.subs.assignTeam')" size="md" @close="requestClose">
    <div v-if="result" class="space-y-3" data-test="team-result">
      <p class="text-body text-fg" data-test="team-result-counts">{{ t('billing.subs.teamResult', { created: result.created, reused: result.reused, failed: result.failures.length }) }}</p>
      <div v-if="result.failures.length" data-test="team-failures">
        <p class="mb-1 text-caption text-fg-muted">{{ t('billing.subs.teamFailures') }}</p>
        <ul class="max-h-[200px] space-y-1 overflow-auto text-caption text-fg">
          <li v-for="(f, i) in result.failures" :key="i" class="flex justify-between gap-3"><span class="truncate">{{ f.name }}</span><span class="shrink-0 text-danger-500">{{ f.message }}</span></li>
        </ul>
      </div>
    </div>
    <form v-else id="sub-team-form" class="space-y-4" novalidate @submit.prevent="submit">
      <div class="flex min-w-0 flex-col gap-1">
        <label for="sub-team-team" class="text-body text-fg">{{ t('billing.subs.team') }}</label>
        <TeamPicker id="sub-team-team" v-model="team" :teams="teams" :placeholder="t('billing.subs.pickTeam')" :aria-label="t('billing.subs.team')" :error="!!errors.team" data-test="team-team" />
        <p v-if="errors.team" class="text-caption text-danger-500">{{ errors.team }}</p>
        <p v-if="team !== null" class="text-caption text-fg-muted" data-test="team-members">{{ membersText }}</p>
      </div>
      <div class="flex min-w-0 flex-col gap-1">
        <label for="sub-team-group" class="text-body text-fg">{{ t('billing.subs.group') }}</label>
        <GxSelect id="sub-team-group" v-model="group" :options="groupOptions" :searchable="false" :placeholder="t('billing.subs.pickGroup')" :aria-label="t('billing.subs.group')" :disabled="groups.length === 0" :error="!!errors.group" data-test="team-group" />
        <p v-if="errors.group" class="text-caption text-danger-500">{{ errors.group }}</p>
      </div>
      <p v-if="groups.length === 0" class="text-caption text-fg-muted">{{ t('billing.subs.groupNone') }}</p>
      <p v-else-if="selectedGroup" class="text-caption tabular-nums text-fg-muted" data-test="team-group-limits">{{ t('billing.subs.groupUnits', limits) }}</p>
      <p v-if="notGranted" class="rounded border border-warning-500 bg-warning-50 px-3 py-2 text-caption text-fg" data-test="team-not-granted">{{ t('billing.subs.notGranted') }}</p>
      <GxInput id="sub-team-days" v-model="days" type="text" inputmode="numeric" :label="t('billing.subs.validity')" :error="errors.days" required autocomplete="off" />
      <GxInput id="sub-team-notes" v-model="notes" :label="t('billing.subs.notes')" :error="errors.notes" maxlength="500" autocomplete="off" />
      <p v-if="errors.form" class="text-caption text-danger-500" data-test="team-error">{{ errors.form }}</p>
    </form>
    <template #footer>
      <template v-if="result">
        <GxButton variant="primary" data-test="team-done" @click="emit('done')">{{ t('billing.subs.teamDone') }}</GxButton>
      </template>
      <template v-else>
        <GxButton :disabled="submitting" @click="requestClose">{{ t('common.cancel') }}</GxButton>
        <GxButton type="submit" form="sub-team-form" variant="primary" :loading="submitting" :disabled="blocked !== ''" :title="blocked || undefined" data-test="team-save">{{ t('billing.subs.assignConfirm') }}</GxButton>
      </template>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { bulkAssignSubscriptions, type AdminGroup } from '@/api/subscriptions'
import { getTeamGroups, listMembers } from '@/api/team'
import type { MemberView, TeamListItem } from '@/api/types'
import { GxButton, GxInput, GxModal, GxSelect, useToast } from '@/components/base'
import { TeamPicker } from '@/components/house'
import { groupLimitsParts } from './subscriptionHelpers'

/**
 * 按团队分配: one subscription for every active member of one team (the team itself, not its subtree). The
 * server takes at most 100 members a call, so a bigger team goes in several calls; assigning is idempotent per
 * member (an existing one is kept, an expired one renewed), so a run that stopped half way can be run again.
 * What happened to each member is shown at the end, with the reason for every failure.
 */
const props = defineProps<{ show: boolean; groups: AdminGroup[]; teams: TeamListItem[] }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'done'): void }>()
const { t, te } = useI18n()
const toast = useToast()

const team = ref<number | null>(null)
const group = ref<number | null>(null)
const days = ref('30')
const notes = ref('')
const submitting = ref(false)
const errors = reactive<Record<string, string>>({})
const members = ref<MemberView[] | null>(null)
const membersState = ref<'idle' | 'loading' | 'failed'>('idle')
const granted = ref<number[] | null>(null)
const result = ref<{ created: number; reused: number; failures: Array<{ id: number; name: string; message: string }> } | null>(null)

const groupOptions = computed(() => props.groups.map((g) => ({ value: g.id, label: g.name })))
const selectedGroup = computed(() => props.groups.find((g) => g.id === group.value) ?? null)
const limits = computed(() => (selectedGroup.value ? groupLimitsParts(selectedGroup.value, t('billing.subs.unlimited')) : { daily: '', weekly: '', monthly: '' }))
const notGranted = computed(() => !!group.value && team.value !== null && granted.value !== null && !granted.value.includes(group.value))
const membersText = computed(() => (membersState.value === 'loading' ? t('billing.subs.teamMembersLoading') : membersState.value === 'failed' ? t('billing.subs.teamMembersFailed') : members.value === null ? '' : members.value.length === 0 ? t('billing.subs.teamMembersNone') : t('billing.subs.teamMembers', { count: members.value.length })))
/** Why the button is off (empty = it is on). */
const blocked = computed(() => (team.value !== null && membersState.value === 'idle' && members.value !== null && members.value.length === 0 ? t('billing.subs.teamMembersNone') : membersState.value === 'loading' ? t('billing.subs.teamMembersLoading') : ''))

watch(
  () => props.show,
  (open) => {
    if (!open) return
    for (const k of Object.keys(errors)) delete errors[k]
    team.value = null
    group.value = props.groups.length === 1 ? props.groups[0].id : null
    days.value = '30'
    notes.value = ''
    members.value = null
    membersState.value = 'idle'
    granted.value = null
    result.value = null
  },
  { immediate: true }
)

let token = 0
watch(team, async (id) => {
  members.value = null
  granted.value = null
  membersState.value = 'idle'
  if (id === null) return
  const mine = ++token
  membersState.value = 'loading'
  try {
    const all: MemberView[] = []
    for (let page = 1; ; page++) {
      const res = await listMembers(id, { status: 'active', page, page_size: 100 })
      all.push(...res.items)
      if (all.length >= res.total || res.items.length === 0) break
    }
    if (mine !== token) return
    members.value = all
    membersState.value = 'idle'
  } catch {
    if (mine !== token) return
    membersState.value = 'failed'
  }
  try {
    const grants = (await getTeamGroups(id)).map((g) => g.group_id)
    if (mine === token) granted.value = grants
  } catch {
    // The note is only a hint; without it the assignment is as possible as before.
  }
})

function requestClose(): void {
  if (!submitting.value) emit('close')
}

/**
 * A member's failure in `errors` is the service's own print of the error: `error: code=409 reason="X"
 * message="..." metadata=map[...]` (or a plain database message). The reason is put in words when it is a known
 * one; else the quoted message; else the text as it is.
 */
function failureText(raw: string): string {
  const reason = /reason="([A-Z_]+)"/.exec(raw)?.[1]
  if (reason === 'SUBSCRIPTION_ASSIGN_CONFLICT') return t('billing.subs.conflictShort')
  if (reason && te(`apiError.${reason}`)) return t(`apiError.${reason}`)
  return /message="([^"]*)"/.exec(raw)?.[1] ?? raw
}

async function submit(): Promise<void> {
  if (submitting.value) return
  for (const k of Object.keys(errors)) delete errors[k]
  if (team.value === null) errors.team = t('billing.subs.pickTeam')
  if (group.value === null) errors.group = t('billing.subs.pickGroup')
  const n = Number(days.value.trim())
  if (!/^\d+$/.test(days.value.trim()) || n < 1 || n > 36500) errors.days = t('billing.subs.validityInvalid')
  if (notes.value.length > 500) errors.notes = t('billing.subs.notesTooLong')
  if (Object.keys(errors).length || !members.value?.length) return
  submitting.value = true
  const nameOf = new Map(members.value.map((m) => [m.native_user_id, m.person.display_name || m.person.email]))
  const out = { created: 0, reused: 0, failures: [] as Array<{ id: number; name: string; message: string }> }
  try {
    const ids = members.value.map((m) => m.native_user_id)
    for (let i = 0; i < ids.length; i += 100) {
      const res = await bulkAssignSubscriptions({ user_ids: ids.slice(i, i + 100), group_id: group.value!, validity_days: n, ...(notes.value.trim() ? { notes: notes.value.trim() } : {}) })
      out.created += res.created_count
      out.reused += res.reused_count
      for (const line of res.errors) {
        // `user <id>: <message>`
        const m = /^user (\d+): (.*)$/s.exec(line)
        const id = m ? Number(m[1]) : 0
        out.failures.push({ id, name: nameOf.get(id) ?? (m ? `#${m[1]}` : ''), message: failureText(m ? m[2] : line) })
      }
    }
    result.value = out
    if (out.failures.length === 0) toast.success(t('billing.subs.teamResult', { created: out.created, reused: out.reused, failed: 0 }))
  } catch (e) {
    // A call that failed as a whole: what the earlier calls did stands, and the run can be repeated.
    errors.form = errorMessage(e)
    if (out.created + out.reused > 0) result.value = out
  } finally {
    submitting.value = false
  }
}
</script>

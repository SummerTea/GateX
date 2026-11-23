<template>
  <GxModal :show="show" :title="t('team.groups.title', { name: team?.name ?? '' })" size="md" @close="requestClose">
    <div class="space-y-3">
      <p class="text-caption text-fg-muted" data-test="groups-rule">{{ t('team.groups.noCascade') }}</p>
      <p v-if="readonly" class="text-caption text-fg-muted" data-test="groups-readonly">{{ t('team.groups.ownReadonly') }}</p>
      <div v-if="loading" class="space-y-2" data-test="groups-loading">
        <GxSkeleton v-for="i in 3" :key="i" height="28px" />
      </div>
      <div v-else-if="loadError" class="flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="groups-load-error">
        <span>{{ loadError }}</span>
        <GxButton size="sm" @click="load">{{ t('house.list.retry') }}</GxButton>
      </div>
      <p v-else-if="options.length === 0" class="py-6 text-center text-body text-fg-muted" data-test="groups-none">{{ t('team.groups.none') }}</p>
      <ul v-else class="divide-y divide-border rounded border border-border" data-test="groups-list">
        <li v-for="g in options" :key="g.id">
          <label :class="['flex items-center gap-3 px-3 py-2 text-body', readonly ? 'cursor-default' : 'cursor-pointer']">
            <input v-model="selected" type="checkbox" :value="g.id" :disabled="readonly" class="h-3.5 w-3.5 rounded border-border-strong accent-brand-500" :data-group="g.id" />
            <span class="min-w-0 flex-1 truncate text-fg">{{ g.name }}<span v-if="g.subscription_type === 'subscription'" class="ml-2 text-caption text-warning-700" data-test="group-subscription">{{ t('team.groups.subscriptionGrant') }}</span></span>
            <span class="text-caption text-fg-muted">{{ g.platform }}</span>
          </label>
        </li>
      </ul>
      <p v-if="error" class="text-caption text-danger-500" data-test="groups-error">{{ error }}</p>
    </div>
    <template #footer>
      <GxButton :disabled="submitting" @click="requestClose">{{ readonly ? t('team.groups.close') : t('common.cancel') }}</GxButton>
      <GxButton v-if="!readonly" variant="primary" :loading="submitting" :disabled="loading || !!loadError || !dirty" data-test="groups-save" @click="save">{{ t('team.form.save') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { getAvailableGroups } from '@/api/groups'
import { getTeamGroups, listAllGroups, listMembers, putTeamGroups } from '@/api/team'
import { errorMessage } from '@/api/errors'
import type { GroupOption, TeamNode } from '@/api/types'
import { GxButton, GxModal, GxSkeleton } from '@/components/base'
import { failedRows, useOutcome } from '@/components/house'

const props = defineProps<{
  show: boolean
  team: TeamNode | null
  platform: boolean
  /** The actor's own team: a team admin can only pass on what it holds (403 GATEX_ESCALATION). */
  ownTeamId: number
}>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved'): void }>()
const { t } = useI18n()
const outcome = useOutcome()

const loading = ref(false)
const loadError = ref('')
const error = ref('')
const submitting = ref(false)
const options = ref<GroupOption[]>([])
const selected = ref<number[]>([])
let original: number[] = []
/** Only the newest load may write: a late answer for a team the dialog has left must never reach the form. */
let loadSeq = 0

/**
 * A team admin cannot change the grants of the team it administers: it could not grant them back
 * (GATEX_ESCALATION checks against its own team), so the dialog shows them read-only. Child teams are editable;
 * the platform administrator is unrestricted.
 */
const readonly = computed(() => !props.platform && props.team?.id === props.ownTeamId)
const dirty = computed(() => JSON.stringify([...selected.value].sort()) !== JSON.stringify([...original].sort()))

async function load() {
  const team = props.team
  if (!team) return
  const seq = ++loadSeq
  loading.value = true
  loadError.value = ''
  error.value = ''
  options.value = []
  selected.value = []
  original = []
  try {
    const current = (await getTeamGroups(team.id)).map((g) => g.group_id)
    let candidates: GroupOption[]
    /** Subscription groups by id, as far as the actor can name them (their real names stay on screen). */
    const subscriptionGroups = new Map<number, GroupOption>()
    if (props.platform) {
      // A subscription group is not limited by team grants (an active subscription is what lets a member use it),
      // so a grant of it would mean nothing: it is assigned in 账单 & 充值 · 订阅, not offered here.
      const all = await listAllGroups()
      candidates = all.filter((g) => g.subscription_type !== 'subscription')
      for (const g of all) if (g.subscription_type === 'subscription') subscriptionGroups.set(g.id, g)
    } else {
      // A team admin may only grant what its own team holds; names come from the groups it can bind.
      const own = new Set((await getTeamGroups(props.ownTeamId)).map((g) => g.group_id))
      const named = new Map((await getAvailableGroups()).map((g) => [g.id, g]))
      const asOption = (id: number): GroupOption => ({ id, name: named.get(id)?.name ?? t('team.groups.unknown', { id }), platform: named.get(id)?.platform ?? '', subscription_type: named.get(id)?.subscription_type })
      candidates = [...own].map(asOption).filter((g) => g.subscription_type !== 'subscription')
      for (const id of own) if (named.get(id)?.subscription_type === 'subscription') subscriptionGroups.set(id, asOption(id))
    }
    if (seq !== loadSeq) return
    // Groups the team already has stay visible even if the actor cannot grant them; a subscription group it holds
    // keeps its name and says its grant means nothing (it can be taken away).
    const known = new Set(candidates.map((c) => c.id))
    options.value = [...candidates, ...current.filter((id) => !known.has(id)).map((id) => subscriptionGroups.get(id) ?? { id, name: t('team.groups.unknown', { id }), platform: '' })]
    original = current
    selected.value = [...current]
  } catch (e) {
    if (seq === loadSeq) loadError.value = errorMessage(e)
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(
  () => [props.show, props.team?.id] as const,
  ([open]) => {
    if (open) void load()
    else loadSeq++ // closing invalidates whatever is still in flight
  },
  { immediate: true }
)

function requestClose() {
  if (!submitting.value) emit('close')
}

/** E-mails of the team's members for the result dialog (best effort; unknown ids stay "成员 #id"). */
async function labelsFor(teamId: number): Promise<(id: number) => string> {
  try {
    const res = await listMembers(teamId, { status: 'all', page_size: 100 })
    const byId = new Map(res.items.map((m) => [m.id, m.person.email]))
    return (id) => byId.get(id) ?? t('house.outcome.member', { id })
  } catch {
    return (id) => t('house.outcome.member', { id })
  }
}

async function save() {
  const team = props.team
  if (!team || submitting.value || readonly.value) return
  submitting.value = true
  error.value = ''
  try {
    const res = await putTeamGroups(team.id, selected.value)
    outcome.done(res, t('team.toast.groupsSaved'))
    emit('saved')
  } catch (e) {
    // A report means the change itself was recorded: close and refresh, the dialog lists what is left.
    if (failedRows(e).length) {
      outcome.failed(e, { title: t('team.outcome.groupsTitle'), memberLabel: await labelsFor(team.id) })
      emit('saved')
    } else error.value = errorMessage(e)
  } finally {
    submitting.value = false
  }
}
</script>

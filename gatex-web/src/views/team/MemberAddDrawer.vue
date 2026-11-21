<template>
  <GxDrawer :show="show" :title="t('team.members.addTitle')" size="md" :close-on-click-outside="false" @close="requestClose">
    <form id="member-add-form" class="space-y-4 p-4" novalidate @submit.prevent="submit">
      <div>
        <label for="member-team" class="mb-1 block text-body text-fg">{{ t('team.members.team') }} <span class="text-danger-500">*</span></label>
        <TeamPicker id="member-team" v-model="teamId" :teams="teams" :disabled-ids="disabledIds" :aria-label="t('team.members.team')" :error="!!errors.team" />
        <p v-if="errors.team" class="mt-1 text-caption text-danger-500">{{ errors.team }}</p>
      </div>
      <GxInput id="member-email" v-model="email" type="email" :label="t('team.members.email')" :error="errors.email" required maxlength="254" autocomplete="off" />
      <GxInput id="member-name" v-model="displayName" :label="t('team.members.name')" :error="errors.name" maxlength="100" autocomplete="off" />
      <div>
        <label for="member-role" class="mb-1 block text-body text-fg">{{ t('team.members.role') }}</label>
        <GxSelect id="member-role" :aria-label="t('team.members.role')" :model-value="role" :options="roleOptions" :searchable="false" @update:model-value="(v) => (role = v as MemberRole)" />
      </div>
      <p v-if="errors.form" class="text-caption text-danger-500" data-test="member-add-error">{{ errors.form }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="member-add-form" variant="primary" :loading="submitting" data-test="member-add-save">{{ t('team.members.add') }}</GxButton>
    </template>
  </GxDrawer>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createMember } from '@/api/team'
import { errorKey, errorMessage } from '@/api/errors'
import type { CreateMemberResult, MemberRole, TeamNode } from '@/api/types'
import { GxButton, GxDrawer, GxInput, GxSelect } from '@/components/base'
import { TeamPicker } from '@/components/house'

const props = defineProps<{ show: boolean; teams: TeamNode[]; defaultTeamId: number | null }>()
const emit = defineEmits<{
  (e: 'close'): void
  /** The member was added (also on 202). `result.temp_password` is present once for a new person. */
  (e: 'added', result: CreateMemberResult, pending: boolean): void
}>()
const { t } = useI18n()

/** A disabled team cannot take members (409 GATEX_TEAM_DISABLED). */
const disabledIds = computed(() => props.teams.filter((x) => x.status !== 'active').map((x) => x.id))
const teamId = ref<number | null>(null)
const email = ref('')
const displayName = ref('')
const role = ref<MemberRole>('team_member')
const submitting = ref(false)
const errors = reactive<Record<string, string>>({})

const roleOptions = computed(() => [
  { value: 'team_member', label: t('role.team_member') },
  { value: 'team_admin', label: t('role.team_admin') }
])

watch(
  () => props.show,
  (open) => {
    if (!open) return
    for (const k of Object.keys(errors)) delete errors[k]
    teamId.value = props.defaultTeamId
    email.value = ''
    displayName.value = ''
    role.value = 'team_member'
    setTimeout(() => document.getElementById('member-email')?.focus(), 0)
  },
  { immediate: true }
)

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

function requestClose() {
  if (!submitting.value) emit('close')
}

async function submit() {
  if (submitting.value) return
  for (const k of Object.keys(errors)) delete errors[k]
  if (teamId.value === null) errors.team = t('team.members.teamRequired')
  if (!EMAIL.test(email.value.trim())) errors.email = t('team.members.emailInvalid')
  if (Object.keys(errors).length) {
    document.getElementById(errors.team ? 'member-team' : 'member-email')?.focus()
    return
  }
  submitting.value = true
  try {
    const res = await createMember(teamId.value!, { email: email.value.trim(), display_name: displayName.value.trim() || undefined, role: role.value })
    emit('added', res.data, !!res.warning)
  } catch (e) {
    const key = errorKey(e)
    if (key === 'GATEX_INVALID_EMAIL') errors.email = errorMessage(e)
    else errors.form = errorMessage(e)
  } finally {
    submitting.value = false
  }
}
</script>

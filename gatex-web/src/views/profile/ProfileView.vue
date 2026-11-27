<template>
  <Page>
    <section class="space-y-4 rounded-lg border border-border bg-surface p-4" data-test="profile-account">
      <h2 class="text-emphasis font-semibold text-ink-900">{{ t('profile.account') }}</h2>
      <KeyValue
        :items="[
          { key: 'email', label: t('auth.email'), value: session.gatex?.user.email },
          { key: 'last', label: t('team.members.lastLogin'), value: lastLogin }
        ]"
      />
      <form class="flex flex-col gap-2 sm:flex-row sm:items-end" novalidate @submit.prevent="saveName">
        <GxInput id="profile-name" v-model="name" class="sm:max-w-sm sm:flex-1" :label="t('profile.displayName')" :error="nameError" maxlength="100" autocomplete="name" />
        <GxButton type="submit" variant="primary" :loading="savingName" :disabled="!nameChanged" data-test="profile-name-save">{{ t('common.save') }}</GxButton>
      </form>
    </section>

    <section class="space-y-3 rounded-lg border border-border bg-surface p-4" data-test="profile-password">
      <h2 class="text-emphasis font-semibold text-ink-900">{{ t('auth.changePassword') }}</h2>
      <!-- Remounted after a change: neither password stays in the page. -->
      <div class="max-w-sm"><ChangePasswordForm :key="passwordForm" @done="passwordForm++" /></div>
    </section>

    <section class="overflow-hidden rounded-lg border border-border bg-surface" data-test="profile-memberships">
      <h2 class="border-b border-border px-4 py-3 text-emphasis font-semibold text-ink-900">{{ t('profile.memberships') }}</h2>
      <GxDataTable :columns="columns" :data="rows" row-key="member_id">
        <template #cell-team="{ row }">
          <span class="font-medium text-fg">{{ row.team.name }}</span>
          <code class="ml-2 font-mono text-caption text-fg-muted">{{ row.team.code }}</code>
          <GxTag v-if="row.member_id === session.member?.member_id" tone="brand" class="ml-2" data-test="current-team">{{ t('profile.current') }}</GxTag>
        </template>
        <template #cell-role="{ row }"><GxTag :tone="row.role === 'team_admin' ? 'brand' : 'neutral'">{{ t(`role.${row.role}`) }}</GxTag></template>
        <template #cell-status="{ row }">
          <GxStatusBadge :status="row.status === 'active' ? 'active' : 'inactive'" :label="t(`team.memberStatus.${row.status}`)" />
        </template>
      </GxDataTable>
    </section>
  </Page>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { GxButton, GxDataTable, GxInput, GxStatusBadge, GxTag, useToast, type Column } from '@/components/base'
import { formatDateTime, KeyValue, Page } from '@/components/house'
import { useSessionStore } from '@/stores/session'
import ChangePasswordForm from '@/views/auth/ChangePasswordForm.vue'

const { t } = useI18n()
const toast = useToast()
const session = useSessionStore()

const name = ref(session.gatex?.user.display_name ?? '')
const nameError = ref('')
const savingName = ref(false)
// An emptied name also counts as a change: saving it is what says a name is required.
const nameChanged = computed(() => name.value.trim() !== (session.gatex?.user.display_name ?? ''))
watch(name, () => (nameError.value = ''))
const passwordForm = ref(0)

const lastLogin = computed(() => formatDateTime(session.gatex?.user.last_login_at) || t('team.members.neverLoggedIn'))
const rows = computed(() => session.memberships)
const columns = computed<Column[]>(() => [
  { key: 'team', label: t('team.members.team') },
  { key: 'role', label: t('team.members.role') },
  { key: 'status', label: t('team.members.status') }
])

onMounted(() => void session.refreshProfile())
// A refresh (or another tab) may bring a newer name; do not overwrite what is being typed.
watch(
  () => session.gatex?.user.display_name,
  (now, before) => {
    if (name.value === (before ?? '')) name.value = now ?? ''
  }
)

async function saveName(): Promise<void> {
  nameError.value = ''
  const next = name.value.trim()
  if (!next) {
    nameError.value = t('profile.nameRequired')
    return
  }
  savingName.value = true
  try {
    await session.updateDisplayName(next)
    name.value = session.gatex?.user.display_name ?? next
    toast.success(t('profile.nameSaved'))
  } catch (e) {
    nameError.value = errorMessage(e)
  } finally {
    savingName.value = false
  }
}
</script>

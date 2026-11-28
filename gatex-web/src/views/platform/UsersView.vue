<template>
  <Page>
    <PageHeader>
      <template #actions>
        <GxButton variant="primary" data-test="user-create" @click="createOpen = true">
          <template #icon><GxIcon name="plus" /></template>
          {{ t('platform.users.create') }}
        </GxButton>
      </template>
    </PageHeader>

    <QueryFilter @search="list.search" @reset="list.reset()">
      <QueryField :label="t('platform.users.keyword')">
        <template #default="{ id }">
          <GxInput :id="id" v-model="list.filters.search" :placeholder="t('platform.users.keywordPlaceholder')" autocomplete="off">
            <template #prefix><GxIcon name="magnifier" /></template>
          </GxInput>
        </template>
      </QueryField>
      <QueryField :label="t('platform.users.status')">
        <template #default="{ id }">
          <GxSelect :id="id" :aria-label="t('platform.users.status')" :model-value="list.filters.status" :options="statusOptions" :searchable="false" @update:model-value="(v) => list.apply({ status: v as StatusFilter })" />
        </template>
      </QueryField>
    </QueryFilter>

    <RowActionsProvider>
      <div class="overflow-hidden rounded-lg border border-border bg-surface" :class="refreshing && 'opacity-60'" :aria-busy="list.loading.value" data-focus-fallback tabindex="-1" data-test="users-table">
        <GxDataTable :columns="columns" :data="list.items.value" :loading="initialLoading" row-key="id">
          <template #cell-email="{ row }"><span class="font-medium text-fg">{{ row.email }}</span></template>
          <template #cell-name="{ row }">{{ row.display_name || '-' }}</template>
          <template #cell-status="{ row }">
            <div class="flex flex-wrap items-center gap-2">
              <!-- A person who is in no team yet is "disabled" on the server with the reason no_team: shown as what it is, not as 已停用. -->
              <GxStatusBadge v-if="row.status !== 'active' && row.disabled_reason === 'no_team'" status="inactive" :label="t('platform.users.noTeam')" data-test="no-team" />
              <template v-else>
                <GxStatusBadge :status="row.status === 'active' ? 'active' : 'inactive'" :label="t(`platform.users.state.${row.status}`)" />
                <span v-if="row.disabled_reason" class="text-caption text-fg-muted" data-test="disabled-reason">{{ reasonText(row.disabled_reason) }}</span>
              </template>
              <GxTag v-if="row.must_change_password" tone="warning" data-test="must-change">{{ t('platform.users.mustChange') }}</GxTag>
            </div>
          </template>
          <template #cell-membership_count="{ row }"><span class="tabular-nums" data-test="membership-count">{{ (row as PersonListItem).membership_count }}</span></template>
          <template #cell-last_login_at="{ row }">
            <span v-if="row.last_login_at" class="tabular-nums">{{ formatDateTime(row.last_login_at) }}</span>
            <span v-else class="text-fg-muted">{{ t('team.members.neverLoggedIn') }}</span>
          </template>
          <template #cell-actions="{ row }">
            <RowActions :inline="{ key: 'memberships', label: t('platform.users.memberships'), icon: 'group' }" :items="menuItems(row)" :handler="(k) => onAction(k, row)" />
          </template>
          <template #empty>
            <TableEmpty :error="list.error.value" :filtered="list.filtered.value" :title="t('platform.users.empty')" @retry="list.reload" @reset="list.reset()" />
          </template>
        </GxDataTable>
        <GxPagination v-if="list.total.value > 0" :total="list.total.value" :page="list.page.value" :page-size="list.pageSize.value" @update:page="list.setPage" @update:page-size="list.setPageSize" />
      </div>
    </RowActionsProvider>

    <OutcomeDialog :state="outcome.state.value" @close="outcome.close" />
    <PersonMembershipsDrawer :show="drawer.open" :person="drawer.row" @close="drawer.open = false" />
    <UserCreateDialog :show="createOpen" @close="createOpen = false" @created="onCreated" />

    <OneTimeSecretDialog
      :show="!!secret"
      :title="t('platform.users.secretTitle')"
      :warning="t('platform.users.secretWarning')"
      :value="secret?.value ?? ''"
      :copy-label="t('team.members.copyPassword')"
      :items="secret?.items"
      @done="secret = null"
    />
  </Page>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { deleteUser, forceLogoutPerson, listUsers, resetUserPassword, setUserStatus } from '@/api/admin'
import { errorMessage } from '@/api/errors'
import type { PersonInfo, PersonListItem } from '@/api/types'
import { GxButton, GxDataTable, GxInput, GxPagination, GxSelect, GxStatusBadge, GxTag, useToast, type Column } from '@/components/base'
import {
  formatDateTime, OneTimeSecretDialog, OutcomeDialog, Page, PageHeader, provideOutcome, QueryField, QueryFilter, RowActions, RowActionsProvider, TableEmpty, type KeyValueItem, type RowMenuItem
} from '@/components/house'
import { GxIcon } from '@/components/icons'
import { enumField, textField } from '@/composables/listFields'
import { createNativeResolver } from '@/composables/nativeUsers'
import { useListPage } from '@/composables/useListPage'
import { useSessionStore } from '@/stores/session'
import PersonMembershipsDrawer from './PersonMembershipsDrawer.vue'
import { heldLabels, settleHeld } from './settle'
import UserCreateDialog from './UserCreateDialog.vue'

const { t, te } = useI18n()
const toast = useToast()
const session = useSessionStore()
const outcome = provideOutcome()

const STATUSES = ['active', 'disabled'] as const
type StatusFilter = (typeof STATUSES)[number] | ''

const list = useListPage({
  fields: { search: textField('', { maxLength: 100 }), status: enumField(STATUSES) },
  // Server side: search (e-mail / name substring), status, page, page_size.
  fetch: async ({ page, pageSize, filters, signal }) => {
    const res = await listUsers({ page, page_size: pageSize, search: filters.search.trim(), status: filters.status }, signal)
    return { items: res.items, total: res.total }
  }
})

const initialLoading = computed(() => list.loading.value && list.items.value.length === 0)
const refreshing = computed(() => list.loading.value && list.items.value.length > 0)

const columns = computed<Column[]>(() => [
  { key: 'email', label: t('team.members.email') },
  { key: 'name', label: t('team.members.name') },
  { key: 'status', label: t('team.members.status') },
  { key: 'membership_count', label: t('platform.users.membershipCount'), class: 'text-right' },
  { key: 'last_login_at', label: t('team.members.lastLogin') },
  { key: 'actions', label: t('team.col.actions') }
])

const statusOptions = computed(() => [{ value: '', label: t('keys.filter.all') }, ...STATUSES.map((s) => ({ value: s, label: t(`platform.users.state.${s}`) }))])
const reasonText = (r: string): string => (te(`platform.users.reason.${r}`) ? t(`platform.users.reason.${r}`) : r)

/**
 * The signed-in platform administrator's own person: the server refuses to disable a platform-admin holder
 * (409 GATEX_PLATFORM_ADMIN_HOLDER). Reset password and forced logout are allowed (they end the administrator's own sessions).
 */
const isSelf = (row: PersonInfo) => row.id === session.gatex?.user.id

function menuItems(row: PersonInfo): RowMenuItem[] {
  const self = isSelf(row)
  const active = row.status === 'active'
  const reason = self ? t('platform.users.selfLocked') : undefined
  // A person without a team is "disabled" only because there is nothing to sign in to: enabling is not the
  // way out (the server keeps the reason), joining a team is.
  const noTeam = !active && row.disabled_reason === 'no_team'
  return [
    {
      key: 'reset',
      label: t('platform.users.resetPassword'),
      icon: 'key',
      confirm: { title: t('platform.users.resetPassword'), message: t('platform.users.resetMessage', { name: row.email }) }
    },
    {
      key: 'logout',
      label: t('team.members.forceLogout'),
      icon: 'logoutRight',
      confirm: { title: t('team.members.forceLogout'), message: t('platform.users.logoutMessage', { name: row.email }) }
    },
    {
      key: 'status',
      label: active ? t('team.members.disable') : t('team.members.enable'),
      icon: active ? 'stop' : 'play',
      disabled: self || noTeam,
      title: noTeam ? t('platform.users.noTeamEnable') : reason,
      confirm: {
        title: active ? t('team.members.disable') : t('team.members.enable'),
        message: active ? t('platform.users.disableMessage', { name: row.email }) : t('team.members.enableMessage', { name: row.email })
      }
    },
    { key: 'sep', label: '', divider: true },
    {
      // The server decides whether it can be done (memberships left, balance held, a platform-admin holder).
      key: 'delete',
      label: t('platform.users.delete'),
      icon: 'trash',
      danger: true,
      disabled: self,
      title: reason,
      confirm: { title: t('platform.users.delete'), message: t('platform.users.deleteMessage', { name: row.email }) }
    }
  ]
}

const createOpen = ref(false)
const resolver = createNativeResolver()
function onCreated(res: { person: PersonInfo; temp_password: string }): void {
  createOpen.value = false
  secret.value = { value: res.temp_password, items: [{ key: 'email', label: t('team.members.email'), value: res.person.email }] }
  toast.success(t('platform.users.created'))
  void list.reload()
}

const drawer = reactive<{ open: boolean; row: PersonInfo | null }>({ open: false, row: null })
/** The one-time temporary password; dropped when the administrator confirms. */
const secret = ref<{ value: string; items: KeyValueItem[] } | null>(null)

async function onAction(key: string, row: PersonInfo): Promise<void> {
  try {
    if (key === 'memberships') {
      drawer.row = row
      drawer.open = true
    } else if (key === 'reset') {
      const res = await resetUserPassword(row.id)
      secret.value = { value: res.temp_password, items: [{ key: 'email', label: t('team.members.email'), value: row.email }] }
      await list.reload()
    } else if (key === 'logout') {
      try {
        const res = await forceLogoutPerson(row.id)
        toast.success(res.admin_row_untouched ? t('platform.users.loggedOutAdminRow') : t('platform.users.loggedOut'))
      } catch (e) {
        // 500 GATEX_LOGOUT_INCOMPLETE: failed[] says which memberships still hold credentials.
        outcome.failed(e, { title: t('platform.users.logoutIncomplete') })
      }
    } else if (key === 'status') {
      const next = row.status === 'active' ? 'disabled' : 'active'
      try {
        const res = await setUserStatus(row.id, next)
        toast.success(next === 'active' ? t('platform.users.enabled') : t('platform.users.disabled'))
        if (res.skipped_protected > 0) toast.info(t('team.toast.skippedProtected', { n: res.skipped_protected }))
      } catch (e) {
        toast.error(errorMessage(e))
      }
      // Applied, partly applied or refused: the list shows what is true now.
      await list.reload()
    } else if (key === 'delete') {
      try {
        await deleteUser(row.id)
        toast.success(t('platform.users.deleted'))
      } catch (e) {
        // 409 GATEX_PERSON_HAS_BALANCE (held[]: settle each row, then delete again) and 500
        // GATEX_PURGE_INCOMPLETE (failed[]) open the dialog; the other refusals are a translated toast.
        outcome.failed(e, {
          title: t('platform.users.deleteFailed'),
          heldLabels: (rows) => heldLabels(resolver, rows),
          settle: settleHeld,
          // The shared text of this reason speaks of a team; here it is a person's memberships.
          summary: (reason, n) => (reason === 'GATEX_PURGE_INCOMPLETE' ? t('platform.users.purgeIncomplete', { n }) : undefined)
        })
      }
      await list.reload()
    }
  } catch (e) {
    toast.error(errorMessage(e))
  }
}
</script>

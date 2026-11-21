<template>
  <GxDrawer :show="show" :title="t('platform.users.membershipsTitle', { name: person?.email ?? '' })" size="lg" @close="emit('close')">
    <div class="space-y-3 p-4">
      <GxDataTable :columns="columns" :data="rows" :loading="loading && rows.length === 0" row-key="id">
        <template #cell-team="{ row }">
          <span class="font-medium text-fg">{{ row.team.name }}</span>
          <code class="ml-2 font-mono text-caption text-fg-muted">{{ row.team.code }}</code>
        </template>
        <template #cell-role="{ row }"><GxTag :tone="row.role === 'team_admin' ? 'brand' : 'neutral'">{{ t(`role.${row.role}`) }}</GxTag></template>
        <template #cell-status="{ row }"><GxStatusBadge :status="row.effective_status === 'active' ? 'active' : row.effective_status === 'removed' ? 'error' : 'inactive'" :label="t(`team.memberStatus.${row.effective_status}`)" /></template>
        <template #cell-actions="{ row }">
          <div class="flex items-center justify-end gap-2">
            <span v-if="lockReason(row)" class="text-caption text-fg-muted" data-test="logout-reason">{{ lockReason(row) }}</span>
            <GxButton size="sm" :disabled="!!lockReason(row)" :loading="busy.has(row.id)" data-test="force-logout" @click="ask = row">{{ t('team.members.forceLogout') }}</GxButton>
          </div>
        </template>
        <template #empty><TableEmpty :error="error" :title="t('platform.users.noMemberships')" @retry="load" /></template>
      </GxDataTable>
    </div>
  </GxDrawer>

  <GxConfirmDialog
    :show="!!ask"
    danger
    :title="t('team.members.forceLogout')"
    :message="t('platform.users.forceLogoutMessage', { name: person?.email ?? '', team: ask?.team.name ?? '' })"
    :confirm-text="t('team.members.forceLogout')"
    :cancel-text="t('common.cancel')"
    @confirm="forceLogout"
    @cancel="ask = null"
  />
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { listPersonMemberships } from '@/api/admin'
import { forceLogoutMember } from '@/api/team'
import { errorMessage } from '@/api/errors'
import type { MemberView, PersonInfo } from '@/api/types'
import { GxButton, GxConfirmDialog, GxDataTable, GxDrawer, GxStatusBadge, GxTag, useToast, type Column } from '@/components/base'
import { TableEmpty } from '@/components/house'
import { useSessionStore } from '@/stores/session'

const props = defineProps<{ show: boolean; person: PersonInfo | null }>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t } = useI18n()
const toast = useToast()
const session = useSessionStore()

const rows = ref<MemberView[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const ask = ref<MemberView | null>(null)
const busy = reactive(new Set<number>())
let seq = 0

const columns = computed<Column[]>(() => [
  { key: 'team', label: t('team.members.team') },
  { key: 'role', label: t('team.members.role') },
  { key: 'status', label: t('team.members.status') },
  { key: 'actions', label: t('team.col.actions'), class: 'text-right' }
])

/** GET /gatex/admin/users/:id/memberships: every membership of the person, unpaginated. */
async function load() {
  const person = props.person
  if (!person) return
  const id = ++seq
  loading.value = true
  error.value = null
  try {
    const res = await listPersonMemberships(person.id)
    if (id !== seq) return
    rows.value = res
  } catch (e) {
    if (id !== seq) return
    rows.value = []
    error.value = errorMessage(e)
  } finally {
    if (id === seq) loading.value = false
  }
}

watch(
  () => [props.show, props.person?.id] as const,
  ([open]) => {
    if (open) {
      rows.value = []
      void load()
    } else seq++
  },
  { immediate: true }
)

/** The administrator's own membership and removed rows cannot be forced out. */
function lockReason(row: MemberView): string | undefined {
  if (row.id === session.member?.member_id) return t('team.members.platformSelf')
  if (row.status === 'removed') return t('team.members.removedRow')
  return undefined
}

async function forceLogout() {
  const row = ask.value
  ask.value = null
  if (!row) return
  busy.add(row.id)
  try {
    await forceLogoutMember(row.id)
    toast.success(t('team.toast.loggedOut'))
  } catch (e) {
    toast.error(errorMessage(e))
  } finally {
    busy.delete(row.id)
  }
}
</script>

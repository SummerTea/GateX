<template>
  <GxDrawer :show="show" :title="t('platform.users.membershipsTitle', { name: person?.email ?? '' })" :width="920" @close="emit('close')">
    <div class="space-y-3">
      <GxDataTable :columns="columns" :data="rows" :loading="loading && rows.length === 0" row-key="id">
        <template #cell-team="{ row }">
          <span class="font-medium text-fg">{{ row.team.name }}</span>
          <code class="ml-2 font-mono text-caption text-fg-muted">{{ row.team.code }}</code>
        </template>
        <template #cell-role="{ row }"><GxTag :tone="row.role === 'team_admin' ? 'brand' : 'neutral'">{{ t(`role.${row.role}`) }}</GxTag></template>
        <template #cell-status="{ row }"><GxStatusBadge :status="shown(row as MemberView) === 'active' ? 'active' : shown(row as MemberView) === 'removed' ? 'error' : 'inactive'" :label="t(`team.memberStatus.${shown(row as MemberView)}`)" data-test="membership-status" /></template>
        <template #cell-balance="{ row }"><span class="tabular-nums" data-test="membership-balance">{{ formatMoney(row.balance, 4) }}</span></template>
        <template #cell-actions="{ row }">
          <!-- AIStack DataTableActions: an action with an icon is an icon-only text button, its label the tooltip -->
          <div class="flex flex-wrap items-center justify-start gap-2">
            <!-- A removed membership whose upstream row still holds (or owes) balance: it blocks deleting the person and the team until settled. -->
            <template v-if="row.status === 'removed'">
              <span v-if="settled[row.id]" class="text-caption text-success-700" data-test="settled">{{ settled[row.id] }}</span>
              <GxButton v-else-if="row.balance !== 0" variant="text" size="sm" :loading="busy.has(row.id)" :aria-label="t('house.outcome.settle')" :title="t('house.outcome.settle')" data-test="settle" @click="askSettle = row">
                <template #icon><GxIcon name="success" /></template>
              </GxButton>
              <span v-else class="text-caption text-fg-muted" data-test="logout-reason">{{ lockReason(row) }}</span>
            </template>
            <template v-else>
              <!-- AIStack: a disabled action says why in its tooltip; the reason is read out, not printed in the cell -->
              <span v-if="lockReason(row)" class="sr-only" data-test="logout-reason">{{ lockReason(row) }}</span>
              <GxButton variant="text" size="sm" :disabled="!!lockReason(row)" :loading="busy.has(row.id)" :aria-label="t('team.members.forceLogout')" :title="lockReason(row) ? `${t('team.members.forceLogout')}（${lockReason(row)}）` : t('team.members.forceLogout')" data-test="force-logout" @click="ask = row">
                <template #icon><GxIcon name="logoutRight" /></template>
              </GxButton>
            </template>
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
  <GxConfirmDialog
    :show="!!askSettle"
    :title="t('house.outcome.settle')"
    :message="askSettle ? t(askSettle.balance < 0 ? 'house.outcome.settleNegative' : 'house.outcome.settleMessage', { name: `${person?.email ?? ''}（${askSettle.team.name}）`, amount: formatMoney(Math.abs(askSettle.balance), 4) }) : ''"
    :confirm-text="t('house.outcome.settle')"
    :cancel-text="t('common.cancel')"
    @confirm="settle"
    @cancel="askSettle = null"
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
import { GxIcon } from '@/components/icons'
import { displayStatus, formatMoney, TableEmpty } from '@/components/house'
import { useSessionStore } from '@/stores/session'
import { settleHeld } from './settle'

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
  { key: 'balance', label: t('team.members.balanceCol'), class: 'text-right' },
  { key: 'actions', label: t('team.col.actions') }
])

/** The server's `display_status`. */
const shown = displayStatus

/* ---- settle a removed membership (POST /gatex/admin/members/:id/settle) ---- */
const askSettle = ref<MemberView | null>(null)
/** What settling did, by member id. */
const settled = reactive<Record<number, string>>({})
async function settle() {
  const row = askSettle.value
  askSettle.value = null
  if (!row || busy.has(row.id)) return
  busy.add(row.id)
  try {
    const text = await settleHeld({ member_id: row.id })
    await load()
    settled[row.id] = text
  } catch (e) {
    toast.error(errorMessage(e))
  } finally {
    busy.delete(row.id)
  }
}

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
      for (const k of Object.keys(settled)) delete settled[Number(k)]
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

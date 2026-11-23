<template>
  <GxDrawer :show="show" :title="t('team.transfers.title')" size="lg" @close="emit('close')">
    <div class="space-y-3 p-4">
      <PageHeader :tabs="tabs" :active-tab="tab" @update:active-tab="(k) => ((tab = k as 'member' | 'team'), (page = 1), load())" />
      <GxDataTable :columns="columns" :data="rows" :loading="loading && rows.length === 0" row-key="id">
        <template #cell-kind="{ row }">{{ t(`team.transfers.kind.${row.kind}`) }}</template>
        <template #cell-amount="{ row }"><span class="tabular-nums">{{ formatMoney(row.amount, 2) }}</span></template>
        <template #cell-from="{ row }">{{ party(row.from, row.from_external) }}</template>
        <template #cell-to="{ row }">{{ party(row.to, row.to_external) }}</template>
        <template #cell-created_at="{ row }"><span class="tabular-nums">{{ formatDateTime(row.created_at) }}</span></template>
        <!-- Notes the system writes (`gatex:removed_member`, `gatex:settle`) are named; a note somebody typed is shown as typed. -->
        <template #cell-notes="{ row }"><span data-test="transfer-note">{{ SYSTEM_NOTES.has(row.notes) ? t(SYSTEM_NOTES.get(row.notes)!) : row.notes }}</span></template>
        <template #empty><TableEmpty :error="error" :title="t('team.transfers.empty')" @retry="load" /></template>
      </GxDataTable>
      <GxPagination v-if="total > 0" :total="total" :page="page" :page-size="pageSize" :show-page-size-selector="false" @update:page="(p) => ((page = p), load())" />
    </div>
  </GxDrawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { listMembers, memberTransfers, teamTransfers } from '@/api/team'
import { errorMessage } from '@/api/errors'
import type { TransferRow } from '@/api/types'
import { GxDataTable, GxDrawer, GxPagination, type Column } from '@/components/base'
import { formatDateTime, formatMoney, PageHeader, TableEmpty } from '@/components/house'

const props = defineProps<{
  show: boolean
  memberId: number | null
  /** The team of the member (its ledger is the second tab, labelled with `teamName`). */
  teamId: number | null
  teamName: string
  /** E-mail of a NATIVE (upstream) user id among the loaded members, or null when it is not one of them. */
  nativeLabel: (nativeId: number) => string | null
}>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t } = useI18n()

/** teamsvc.RemovalReclaimNote and teamsvc.SettleNote: the notes of ledger rows GateX writes itself. */
const SYSTEM_NOTES = new Map([
  ['gatex:removed_member', 'team.transfers.note.removedMember'],
  ['gatex:settle', 'team.transfers.note.settle']
])

const tab = ref<'member' | 'team'>('member')
const rows = ref<TransferRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const loading = ref(false)
const error = ref<string | null>(null)
let seq = 0

const tabs = computed(() => [
  { key: 'member', label: t('team.transfers.tabMember') },
  { key: 'team', label: props.teamName || t('team.transfers.tabTeam') }
])
const columns = computed<Column[]>(() => [
  { key: 'created_at', label: t('team.transfers.col.time') },
  { key: 'kind', label: t('team.transfers.col.kind') },
  { key: 'amount', label: t('team.transfers.col.amount') },
  { key: 'from', label: t('team.transfers.col.from') },
  { key: 'to', label: t('team.transfers.col.to') },
  { key: 'notes', label: t('team.transfers.col.notes') }
])

/**
 * from / to are native user ids. A masked id (outside the viewer's scope) is "团队外账号"; an id that is not among
 * the loaded members is shown as a neutral "账号 #id" - never as somebody else's e-mail.
 */
const party = (id: number | null, external: boolean): string =>
  id === null ? (external ? t('team.transfers.external') : '-') : props.nativeLabel(id) ?? looked.value.get(id) ?? t('team.transfers.unknownAccount', { id })

/** Native id -> e-mail of the member's team (looked up when the list on screen does not hold a party). */
const looked = ref(new Map<number, string>())

/** Best effort: the parties of a ledger row are usually members of the same team, even when a filter hides them. */
async function lookUpParties(items: TransferRow[]) {
  const unknown = items.flatMap((r) => [r.from, r.to]).filter((n): n is number => n !== null && props.nativeLabel(n) === null && !looked.value.has(n))
  if (unknown.length === 0 || props.teamId === null) return
  try {
    const res = await listMembers(props.teamId, { subtree: true, status: 'all', page_size: 100 })
    looked.value = new Map([...looked.value, ...res.items.map((m) => [m.native_user_id, m.person.email] as [number, string])])
  } catch {
    // The neutral "账号 #id" stays.
  }
}

async function load() {
  const id = ++seq
  loading.value = true
  error.value = null
  try {
    const res =
      tab.value === 'member' && props.memberId !== null
        ? await memberTransfers(props.memberId, { page: page.value, page_size: pageSize })
        : await teamTransfers(props.teamId ?? 0, { page: page.value, page_size: pageSize })
    if (id !== seq) return
    rows.value = res.items
    total.value = res.total
    void lookUpParties(res.items)
  } catch (e) {
    if (id !== seq) return
    rows.value = []
    total.value = 0
    error.value = errorMessage(e)
  } finally {
    if (id === seq) loading.value = false
  }
}

watch(
  () => props.show,
  (open) => {
    if (!open) return
    tab.value = 'member'
    page.value = 1
    rows.value = []
    looked.value = new Map()
    void load()
  },
  { immediate: true }
)
</script>

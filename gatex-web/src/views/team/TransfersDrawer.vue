<template>
  <GxDrawer :show="show" :title="title ?? t('team.transfers.title')" :width="920" @close="emit('close')">
    <div class="space-y-3">
      <PageHeader :tabs="tabs" :active-tab="tab" @update:active-tab="(k) => ((tab = k), (page = 1), load())" />
      <GxDataTable :columns="columns" :data="rows" :loading="loading && rows.length === 0" row-key="id">
        <template #cell-kind="{ row }">{{ transferKindLabel(row.kind, t, te) }}</template>
        <template #cell-amount="{ row }"><span class="tabular-nums">{{ formatMoney(row.amount, 2) }}</span></template>
        <template #cell-from="{ row }">{{ party(row.from, row.from_external) }}</template>
        <template #cell-to="{ row }">{{ party(row.to, row.to_external) }}</template>
        <template #cell-created_at="{ row }"><span class="tabular-nums">{{ formatDateTime(row.created_at) }}</span></template>
        <!-- Notes the system writes (`gatex:removed_member`, `gatex:settle`) are named; a note somebody typed is shown as typed. -->
        <template #cell-notes="{ row }"><span data-test="transfer-note">{{ transferNote(row.notes, t) }}</span></template>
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
import type { MemberView, TransferRow } from '@/api/types'
import { GxDataTable, GxDrawer, GxPagination, type Column } from '@/components/base'
import { formatDateTime, formatMoney, PageHeader, TableEmpty } from '@/components/house'
import { createNativeResolver } from '@/composables/nativeUsers'
import { useSessionStore } from '@/stores/session'
import { transferKindLabel, transferNote } from './transferNotes'

const props = defineProps<{
  show: boolean
  memberId: number | null
  /** The team of the member (its ledger is the second tab, labelled with `teamName`). */
  teamId: number | null
  teamName: string
  /** E-mail of a NATIVE (upstream) user id among the loaded members, or null when it is not one of them. */
  nativeLabel: (nativeId: number) => string | null
  /** Replaces the default title (the billing page says the team ledger includes the teams below). */
  title?: string
  /**
   * Opened for a person (用户管理 · 余额记录): every membership is its own upstream account, so there is one tab
   * per membership (its team's name) instead of the member / team pair; `memberId` and `teamId` are not used.
   */
  memberships?: MemberView[] | null
}>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t, te } = useI18n()
const session = useSessionStore()
const resolver = createNativeResolver()

/** 'member' | 'team', or `m:<member id>` for a membership of a person. */
const tab = ref('member')
const rows = ref<TransferRow[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const loading = ref(false)
const error = ref<string | null>(null)
let seq = 0

// Opened for a team alone (no member), there is only the team's ledger: no tabs.
const tabs = computed(() =>
  props.memberships
    ? props.memberships.map((m) => ({ key: `m:${m.id}`, label: m.status === 'removed' ? `${m.team.name}（${t('team.memberStatus.removed')}）` : m.team.name }))
    : props.memberId === null
      ? []
      : [
          { key: 'member', label: t('team.transfers.tabMember') },
          { key: 'team', label: props.teamName || t('team.transfers.tabTeam') }
        ]
)
/** The membership a person's tab shows, or null outside the person view. */
const personMember = (key: string): number | null => (key.startsWith('m:') ? Number(key.slice(2)) : null)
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

/** At most this many pages of 100 members are read to name the parties (a scope of 500 members is already large). */
const LOOKUP_MAX_PAGES = 5

/**
 * Best effort: who the parties of a ledger row are. A party the viewer can see is somewhere in the viewer's
 * own scope (the server masks everything else), which is wider than the team on screen: the administrator
 * of a parent team handles the rows of the teams below. The platform administrator's lookup is exact
 * (the native-user resolver); a team administrator's reads the members of their own scope.
 */
async function lookUpParties(items: TransferRow[]) {
  const unknown = items.flatMap((r) => [r.from, r.to]).filter((n): n is number => n !== null && props.nativeLabel(n) === null && !looked.value.has(n))
  if (unknown.length === 0) return
  try {
    const found = new Map<number, string>()
    if (session.isPlatformAdmin) {
      for (const [id, r] of await resolver.resolve(unknown)) if (r) found.set(id, r.person.email)
    } else {
      const root = session.member?.team.id
      if (!root) return
      for (let page = 1, seen = 0; page <= LOOKUP_MAX_PAGES; page++) {
        const res = await listMembers(root, { subtree: true, status: 'all', page, page_size: 100 })
        for (const m of res.items) found.set(m.native_user_id, m.person.email)
        seen += res.items.length
        if (seen >= res.total || res.items.length === 0) break
      }
    }
    looked.value = new Map([...looked.value, ...found])
  } catch {
    // The neutral "账号 #id" stays.
  }
}

async function load() {
  const id = ++seq
  loading.value = true
  error.value = null
  try {
    const own = personMember(tab.value)
    const res =
      own !== null
        ? await memberTransfers(own, { page: page.value, page_size: pageSize })
        : props.memberships
          ? { items: [], total: 0 } // a person without memberships has no ledger
          : tab.value === 'member' && props.memberId !== null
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
    tab.value = props.memberships?.length ? `m:${props.memberships[0].id}` : 'member'
    page.value = 1
    rows.value = []
    looked.value = new Map()
    void load()
  },
  { immediate: true }
)
</script>

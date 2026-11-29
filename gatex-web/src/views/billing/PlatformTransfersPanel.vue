<template>
  <div class="flex flex-col gap-4" data-test="platform-transfers">
    <QueryFilter @search="list.search" @reset="list.reset()">
      <QueryField :label="t('billing.kind')">
        <template #default="{ id }">
          <GxSelect :id="id" :aria-label="t('billing.kind')" :model-value="list.filters.kind" :options="kindOptions" :searchable="false" data-test="kind-filter" @update:model-value="(v) => list.apply({ kind: v as KindFilter })" />
        </template>
      </QueryField>
      <QueryField :label="t('team.members.team')">
        <template #default="{ id }">
          <TeamPicker :id="id" :model-value="list.filters.team" :teams="scope.teams.value" :placeholder="t('billing.allTeams')" :aria-label="t('team.members.team')" data-test="team-filter" @update:model-value="(v) => list.apply({ team: v })" />
        </template>
      </QueryField>
      <QueryField :label="t('usage.filter.range')">
        <template #default>
          <GxDateRangePicker :start-date="list.filters.range.from" :end-date="list.filters.range.to" @change="(r) => list.apply({ range: { from: r.startDate, to: r.endDate } })" />
        </template>
      </QueryField>
    </QueryFilter>

    <div class="overflow-hidden rounded-lg border border-border bg-surface" :class="refreshing && 'opacity-60'" :aria-busy="list.loading.value" data-focus-fallback tabindex="-1" data-test="platform-transfers-table">
      <GxDataTable :columns="columns" :data="list.items.value" :loading="initialLoading" row-key="id">
        <template #cell-created_at="{ row }"><span class="tabular-nums">{{ formatDateTime(row.created_at) }}</span></template>
        <template #cell-kind="{ row }">{{ transferKindLabel(row.kind, t, te) }}</template>
        <template #cell-amount="{ row }"><span class="tabular-nums">{{ formatMoney(row.amount, 4) }}</span></template>
        <template #cell-from="{ row }">
          <PartyCell :id="(row as TransferRow).from" :who="who" />
        </template>
        <!-- A mint has no sender and a deduct no receiver (the money leaves the system): that side is "-". -->
        <template #cell-to="{ row }">
          <PartyCell :id="(row as TransferRow).to" :who="who" />
        </template>
        <template #cell-notes="{ row }"><span data-test="transfer-note">{{ transferNote(row.notes, t) }}</span></template>
        <template #empty>
          <TableEmpty :error="list.error.value" :filtered="list.filtered.value" :title="t('billing.transfersEmpty')" @retry="list.reload" @reset="list.reset()" />
        </template>
      </GxDataTable>
      <GxPagination v-if="list.total.value > 0" :total="list.total.value" :page="list.page.value" :page-size="list.pageSize.value" @update:page="list.setPage" @update:page-size="list.setPageSize" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { adminTransfers } from '@/api/billing'
import type { ResolvedNativeUser } from '@/api/admin'
import type { TransferRow } from '@/api/types'
import { GxDataTable, GxDateRangePicker, GxPagination, GxSelect, type Column } from '@/components/base'
import { formatDateTime, formatMoney, QueryField, QueryFilter, TableEmpty, TeamPicker } from '@/components/house'
import { dateRangeField, enumField, idField } from '@/composables/listFields'
import { createNativeResolver } from '@/composables/nativeUsers'
import { useListPage } from '@/composables/useListPage'
import { useTeamScope } from '@/composables/useTeamScope'
import { TRANSFER_KINDS, transferKindLabel, transferNote } from '@/views/team/transferNotes'
import PartyCell from './PartyCell.vue'

/**
 * 全平台流水: the ledger of the whole platform, newest first, nothing masked. The two sides are upstream user
 * ids; the native-user resolver names them (one request per page, never one per row).
 */
const { t, te } = useI18n()
const scope = useTeamScope()
const resolver = createNativeResolver()

const KINDS = TRANSFER_KINDS
type KindFilter = (typeof KINDS)[number] | ''

/** Native id -> who it is; an id the lookup could not name is left out (the cell then says "账号 #id"). */
const who = ref(new Map<number, ResolvedNativeUser>())

async function lookUp(items: TransferRow[]): Promise<void> {
  try {
    const found = await resolver.resolve(items.flatMap((r) => [r.from, r.to]))
    const next = new Map(who.value)
    for (const [id, r] of found) if (r) next.set(id, r)
    who.value = next
  } catch {
    // Best effort: the neutral "账号 #id" stays.
  }
}

const list = useListPage({
  fields: { kind: enumField(KINDS), team: idField(), range: dateRangeField() },
  fetch: async ({ page, pageSize, filters, signal }) => {
    const res = await adminTransfers({ kind: filters.kind, team_id: filters.team, start: filters.range.from, end: filters.range.to, page, page_size: pageSize }, signal)
    void lookUp(res.items)
    return { items: res.items, total: res.total }
  }
})
const initialLoading = computed(() => list.loading.value && list.items.value.length === 0)
const refreshing = computed(() => list.loading.value && list.items.value.length > 0)
const kindOptions = computed(() => [{ value: '', label: t('billing.allKinds') }, ...KINDS.map((k) => ({ value: k, label: transferKindLabel(k, t, te) }))])

const columns = computed<Column[]>(() => [
  { key: 'created_at', label: t('billing.col.time') },
  { key: 'kind', label: t('billing.col.kind') },
  { key: 'amount', label: t('billing.col.amount') },
  { key: 'from', label: t('billing.col.from') },
  { key: 'to', label: t('billing.col.to') },
  { key: 'notes', label: t('billing.col.notes') }
])
</script>

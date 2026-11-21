<template>
  <Page>
    <QueryFilter @search="list.search" @reset="onReset">
      <QueryField :label="t('team.members.team')">
        <template #default="{ id }">
          <TeamPicker :id="id" :model-value="teamId" :teams="scope.teams.value" :aria-label="t('team.members.team')" @update:model-value="onTeam" />
        </template>
      </QueryField>
      <QueryField :label="t('team.usage.range')">
        <template #default>
          <GxDateRangePicker :start-date="range.from" :end-date="range.to" @change="onRange" />
          <p v-if="rangeError" class="text-caption text-danger-500" data-test="range-error">{{ rangeError }}</p>
        </template>
      </QueryField>
      <QueryField label-hidden>
        <template #default="{ id }">
          <label class="flex h-ctl items-center gap-2 text-body text-fg">
            <input :id="id" type="checkbox" :checked="list.filters.subtree" class="h-3.5 w-3.5 rounded border-border-strong accent-brand-500" data-test="subtree" @change="list.apply({ subtree: ($event.target as HTMLInputElement).checked })" />
            {{ t('team.members.subtreeHint') }}
          </label>
        </template>
      </QueryField>
    </QueryFilter>

    <section v-if="list.error.value" class="rounded-lg border border-border bg-surface" data-test="usage-error">
      <TableEmpty :error="list.error.value" @retry="list.reload" />
    </section>
    <template v-else>
      <section class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="usage-stats">
        <template v-if="!result">
          <div v-for="i in 4" :key="i" class="flex h-[74px] items-center gap-3 rounded-lg border border-border bg-surface p-4 shadow-card"><GxSkeleton height="20px" width="60%" /></div>
        </template>
        <template v-else>
          <GxStatCard :title="t('team.usage.requests')" :value="formatNumber(result.requests)" :icon="icon('chartBar')" />
          <GxStatCard :title="t('team.usage.tokens')" :value="formatCompact(result.total_tokens)" :icon="icon('grid')" icon-variant="success" />
          <GxStatCard :title="t('team.usage.cost')" :value="formatMoney(result.total_cost)" :icon="icon('clock')" icon-variant="warning" />
          <GxStatCard :title="t('team.usage.members')" :value="result.member_count" :icon="icon('users')" />
        </template>
      </section>

      <p v-if="zeroCostHint" class="text-caption text-fg-muted" data-test="zero-cost-hint">{{ t('team.usage.zeroCostHint') }}</p>

      <section class="overflow-hidden rounded-lg border border-border bg-surface" :class="refreshing && 'opacity-60'" :aria-busy="list.loading.value" data-test="usage-members">
        <GxDataTable :columns="memberColumns" :data="memberRows" :loading="initialLoading" row-key="member_id">
          <template #cell-display_name="{ row }">
            <div class="flex items-center gap-2">
              <div class="min-w-0"><p class="truncate font-medium text-fg">{{ row.display_name || row.email }}</p><p v-if="row.display_name" class="truncate text-caption text-fg-muted">{{ row.email }}</p></div>
              <GxTag v-if="row.member_status !== 'active'" :tone="row.member_status === 'removed' ? 'danger' : 'warning'" data-test="member-status">{{ t(`team.memberStatus.${row.member_status}`) }}</GxTag>
            </div>
          </template>
          <template #cell-requests="{ row }"><span class="tabular-nums">{{ formatNumber(row.requests) }}</span></template>
          <template #cell-input_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.input_tokens) }}</span></template>
          <template #cell-output_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.output_tokens) }}</span></template>
          <template #cell-cache_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.cache_tokens) }}</span></template>
          <template #cell-total_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.total_tokens) }}</span></template>
          <template #cell-cost="{ row }"><span class="tabular-nums">{{ formatMoney(row.cost, 4) }}</span></template>
          <template #empty><TableEmpty :title="t('team.usage.empty')" /></template>
        </GxDataTable>
        <div v-if="unlisted" class="flex items-center justify-between gap-3 border-t border-border bg-canvas px-4 py-3 text-body" data-test="usage-unlisted">
          <span class="text-fg-muted">{{ t('team.usage.unlisted') }}</span>
          <span class="tabular-nums text-fg">
            {{ t('team.usage.requests') }} {{ formatNumber(result!.unlisted_usage.requests) }} · {{ t('team.usage.tokens') }} {{ formatNumber(result!.unlisted_usage.total_tokens) }} · {{ t('team.usage.cost') }} {{ formatMoney(result!.unlisted_cost, 4) }}
          </span>
        </div>
      </section>

      <section v-if="list.applied.value.subtree && (result?.by_team?.length ?? 0) > 0" class="overflow-hidden rounded-lg border border-border bg-surface" data-test="usage-teams">
        <GxDataTable :columns="teamColumns" :data="teamRows" row-key="team_id">
          <template #cell-name="{ row }"><span :style="{ paddingLeft: `${row.level * 16}px` }" class="font-medium text-fg">{{ row.name }}</span></template>
          <template #cell-requests="{ row }"><span class="tabular-nums">{{ formatNumber(row.requests) }}</span></template>
          <template #cell-total_tokens="{ row }"><span class="tabular-nums">{{ formatNumber(row.total_tokens) }}</span></template>
          <template #cell-cost="{ row }"><span class="tabular-nums">{{ formatMoney(row.cost, 4) }}</span></template>
          <template #cell-subtree_cost="{ row }"><span class="tabular-nums">{{ formatMoney(row.subtree_cost, 4) }}</span></template>
        </GxDataTable>
      </section>
    </template>
  </Page>
</template>

<script setup lang="ts">
import { computed, h, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { teamUsage } from '@/api/team'
import { GxDataTable, GxDateRangePicker, GxSkeleton, GxStatCard, GxTag, type Column } from '@/components/base'
import { formatCompact, formatDate, formatMoney, Page, QueryField, QueryFilter, TableEmpty, TeamPicker } from '@/components/house'
import { GxIcon, type GxIconName } from '@/components/icons'
import { boolField, dateRangeField, idField } from '@/composables/listFields'
import { useListPage } from '@/composables/useListPage'
import { useTeamScope } from '@/composables/useTeamScope'
import { useSessionStore } from '@/stores/session'

const { t } = useI18n()
const session = useSessionStore()
const scope = useTeamScope()

/** usage.MaxRange: 93 days; the dates are inclusive, so at most 93 of them. */
const MAX_DAYS = 93
const DEFAULT_DAYS = 30

const ownTeamId = computed(() => session.member?.team.id ?? 0)
const rangeError = ref('')

const dayMs = 86400000
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / dayMs) + 1

/** The range in use: the URL's, or the last 30 days. */
function effective(r: { from: string; to: string }): { from: string; to: string } {
  if (r.from && r.to) return r
  const end = new Date()
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (DEFAULT_DAYS - 1))
  return { from: r.from || formatDate(start), to: r.to || formatDate(end) }
}

const list = useListPage({
  fields: { team: idField(), subtree: boolField(), range: dateRangeField() },
  fetch: async ({ filters, signal }) => {
    const { from, to } = effective(filters.range)
    // Checked here as well as in the picker: a deep link can carry any range.
    if (from > to) throw { message: t('team.usage.rangeInverted') }
    if (daysBetween(from, to) > MAX_DAYS) throw { message: t('team.usage.rangeTooLarge', { max: MAX_DAYS }) }
    const res = await teamUsage(filters.team ?? ownTeamId.value, { start: from, end: to, subtree: filters.subtree }, signal)
    // `extra` is kept by useListPage only for the response it accepts (a stale one is dropped).
    return { items: res.by_member, total: res.by_member.length, extra: res }
  }
})
const result = computed(() => list.extra.value)

const teamId = computed(() => list.applied.value.team ?? ownTeamId.value)
const range = computed(() => effective(list.filters.range))
const onTeam = (id: number | null) => list.apply({ team: id === null || id === ownTeamId.value ? null : id })

function onRange(r: { startDate: string; endDate: string }) {
  rangeError.value = ''
  if (daysBetween(r.startDate, r.endDate) > MAX_DAYS) {
    rangeError.value = t('team.usage.rangeTooLarge', { max: MAX_DAYS })
    return
  }
  void list.apply({ range: { from: r.startDate, to: r.endDate } })
}

/** 重置 clears the range and 含下级 but keeps the picked team (as on the members page). */
function onReset() {
  rangeError.value = ''
  void list.reset(['team'])
}

const initialLoading = computed(() => list.loading.value && result.value === null)
const refreshing = computed(() => list.loading.value && result.value !== null)

const memberRows = computed(() => list.items.value.map((m) => ({ ...m, cache_tokens: m.cache_creation_tokens + m.cache_read_tokens })))
const memberColumns = computed<Column[]>(() => [
  { key: 'display_name', label: t('team.usage.col.member'), sortable: true },
  ...(list.applied.value.subtree ? [{ key: 'team_code', label: t('team.members.team'), sortable: true }] : []),
  { key: 'requests', label: t('team.usage.requests'), sortable: true },
  { key: 'input_tokens', label: t('team.usage.col.input'), sortable: true },
  { key: 'output_tokens', label: t('team.usage.col.output'), sortable: true },
  { key: 'cache_tokens', label: t('team.usage.col.cache'), sortable: true },
  { key: 'total_tokens', label: t('team.usage.tokens'), sortable: true },
  { key: 'cost', label: t('team.usage.cost'), sortable: true }
])

const teamRows = computed(() => {
  const base = Math.min(...(result.value?.by_team ?? []).map((x) => x.path.split('/').filter(Boolean).length))
  return (result.value?.by_team ?? []).map((x) => ({ ...x, level: x.path.split('/').filter(Boolean).length - base }))
})
const teamColumns = computed<Column[]>(() => [
  { key: 'name', label: t('team.usage.col.team') },
  { key: 'requests', label: t('team.usage.requests') },
  { key: 'total_tokens', label: t('team.usage.tokens') },
  { key: 'cost', label: t('team.usage.col.ownCost') },
  { key: 'subtree_cost', label: t('team.usage.col.subtreeCost') }
])

/** The bucket of soft-deleted members / teams, which have no row of their own. */
const unlisted = computed(() => !!result.value && (result.value.unlisted_usage.requests > 0 || result.value.unlisted_cost > 0))
/** Requests count every record, cost only billed ones: say so only when the screen shows the effect. */
const zeroCostHint = computed(() => memberRows.value.some((r) => r.requests > 0 && r.cost === 0))

const formatNumber = (n: number): string => (n || 0).toLocaleString('en-US')
const icon = (name: GxIconName) => (_p: unknown, { attrs }: { attrs: Record<string, unknown> }) => h(GxIcon, { name, ...attrs })
</script>

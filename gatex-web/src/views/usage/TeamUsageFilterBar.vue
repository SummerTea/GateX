<template>
  <QueryFilter @search="emit('search')" @reset="onReset">
    <QueryField :label="t('team.members.team')">
      <template #default="{ id }">
        <TeamPicker :id="id" :model-value="teamId" :teams="teams" :aria-label="t('team.members.team')" @update:model-value="onTeam" />
      </template>
    </QueryField>
    <QueryField :label="t('usage.filter.range')">
      <template #default>
        <GxDateRangePicker :start-date="range.from" :end-date="range.to" @change="onRange" />
        <p v-if="rangeError" class="text-caption text-danger-500" data-test="range-error">{{ rangeError }}</p>
      </template>
    </QueryField>
    <QueryField :label="t('usage.filter.member')">
      <template #default="{ id }">
        <GxSelect
          :id="id"
          :aria-label="t('usage.filter.member')"
          :model-value="filters.member"
          :options="memberOptions"
          :placeholder="t('usage.filter.all')"
          :loading="members.loading"
          remote
          clearable
          data-test="member-filter"
          @search="searchMembers"
          @update:model-value="(v) => emit('apply', { member: typeof v === 'number' ? v : null })"
        />
      </template>
    </QueryField>
    <QueryField label-hidden>
      <template #default="{ id }">
        <label class="flex h-ctl items-center gap-2 text-body text-fg">
          <input :id="id" type="checkbox" :checked="filters.subtree" class="h-3.5 w-3.5 rounded border-border-strong accent-brand-500" data-test="subtree" @change="emit('apply', { subtree: ($event.target as HTMLInputElement).checked, member: null })" />
          {{ t('team.members.subtreeHint') }}
        </label>
      </template>
    </QueryField>
    <template #more>
      <QueryField :label="t('usage.filter.requestId')" :active="filters.request !== ''">
        <template #default="{ id }">
          <GxInput :id="id" :model-value="filters.request" autocomplete="off" @update:model-value="(v) => emit('draft', { request: String(v) })" />
        </template>
      </QueryField>
      <QueryField :label="t('usage.filter.model')" :active="filters.model !== ''">
        <template #default="{ id }">
          <GxInput :id="id" :model-value="filters.model" :placeholder="t('usage.filter.modelExact')" autocomplete="off" @update:model-value="(v) => emit('draft', { model: String(v) })" />
        </template>
      </QueryField>
      <QueryField :label="t('usage.filter.kind')" :active="filters.stream !== ''">
        <template #default="{ id }">
          <GxSelect :id="id" :aria-label="t('usage.filter.kind')" :model-value="filters.stream" :options="streamChoices" :searchable="false" @update:model-value="(v) => emit('apply', { stream: v })" />
        </template>
      </QueryField>
      <QueryField :label="t('usage.filter.billing')" :active="filters.billing !== ''">
        <template #default="{ id }">
          <GxSelect :id="id" :aria-label="t('usage.filter.billing')" :model-value="filters.billing" :options="billingChoices" :searchable="false" @update:model-value="(v) => emit('apply', { billing: v })" />
        </template>
      </QueryField>
    </template>
  </QueryFilter>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { listMembers } from '@/api/team'
import type { TeamListItem } from '@/api/types'
import { GxDateRangePicker, GxInput, GxSelect } from '@/components/base'
import { QueryField, QueryFilter, TeamPicker } from '@/components/house'
import { effectiveRange, rangeDays, TEAM_RANGE_MAX_DAYS, type TeamUsageFilterValues } from './usageFilters'

/**
 * The filter bar of the team call list. Team, range, 含下级 and member apply at once; the request id and the
 * model (both exact matches on the server) are typed and applied by 搜索.
 */
const props = defineProps<{
  /** The draft of the list page (useListPage `filters`). */
  filters: TeamUsageFilterValues
  /** The teams of the actor's scope. */
  teams: TeamListItem[]
  /** The team in use while the filter names none. */
  ownTeamId: number
}>()
const emit = defineEmits<{
  (e: 'search'): void
  /** 重置: everything but the picked team. */
  (e: 'reset'): void
  /** Commit these fields (and the rest of the draft) now. */
  (e: 'apply', patch: Record<string, unknown>): void
  /** Edit the draft only; 搜索 commits it. */
  (e: 'draft', patch: Record<string, unknown>): void
}>()
const { t } = useI18n()

const teamId = computed(() => props.filters.team ?? props.ownTeamId)
const range = computed(() => effectiveRange(props.filters.range))
const rangeError = ref('')

// A member belongs to one team: another team (or scope) starts without a member filter.
const onTeam = (id: number | null) => emit('apply', { team: id === null || id === props.ownTeamId ? null : id, member: null })

function onRange(r: { startDate: string; endDate: string }): void {
  rangeError.value = ''
  if (rangeDays(r.startDate, r.endDate) > TEAM_RANGE_MAX_DAYS) {
    rangeError.value = t('team.usage.rangeTooLarge', { max: TEAM_RANGE_MAX_DAYS })
    return
  }
  emit('apply', { range: { from: r.startDate, to: r.endDate } })
}

function onReset(): void {
  rangeError.value = ''
  emit('reset')
}

/*
 * ---- member filter: searched on the server (GET /teams/:id/members?q=), the first 20 matches ----
 * Removed members are offered too: their calls are still in the list.
 */
const members = reactive<{ loading: boolean; rows: Array<{ value: number; label: string }> }>({ loading: false, rows: [] })
/** Every member name seen so far, by member id. */
const names = reactive<Record<number, string>>({})
let memberController: AbortController | null = null

async function searchMembers(q: string): Promise<void> {
  memberController?.abort()
  const mine = (memberController = new AbortController())
  members.loading = true
  try {
    const res = await listMembers(teamId.value, { q: q || undefined, subtree: props.filters.subtree, status: 'all', page: 1, page_size: 20 }, mine.signal)
    if (mine.signal.aborted) return
    members.rows = res.items.map((m) => ({ value: m.id, label: m.person.display_name ? `${m.person.display_name}（${m.person.email}）` : m.person.email }))
    for (const m of members.rows) names[m.value] = m.label
  } catch {
    if (!mine.signal.aborted) members.rows = []
  } finally {
    if (!mine.signal.aborted) members.loading = false
  }
}
watch(() => [teamId.value, props.filters.subtree], () => void searchMembers(''), { immediate: true })
onBeforeUnmount(() => memberController?.abort())

/** The picked member stays selectable (and named) when the current search does not hold it. */
const memberOptions = computed(() => {
  const picked = props.filters.member
  if (picked === null || members.rows.some((m) => m.value === picked)) return members.rows
  return [{ value: picked, label: names[picked] ?? t('usage.filter.memberId', { id: picked }) }, ...members.rows]
})

const all = { value: '', label: t('usage.filter.all') }
const streamChoices = computed(() => [all, { value: '1', label: t('usage.kind.stream') }, { value: '0', label: t('usage.filter.notStream') }])
const billingChoices = computed(() => [all, { value: '0', label: t('usage.billing.balance') }, { value: '1', label: t('usage.billing.subscription') }])
</script>

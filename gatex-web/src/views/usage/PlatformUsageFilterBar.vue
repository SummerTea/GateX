<template>
  <QueryFilter @search="emit('search')" @reset="emit('reset')">
    <QueryField :label="t('usage.filter.range')">
      <template #default>
        <GxDateRangePicker :start-date="range.from" :end-date="range.to" @change="(r) => emit('apply', { range: { from: r.startDate, to: r.endDate } })" />
      </template>
    </QueryField>
    <QueryField :label="t('usage.filter.user')">
      <template #default="{ id }">
        <GxSelect
          :id="id"
          :aria-label="t('usage.filter.user')"
          :model-value="filters.user"
          :options="withPicked(users, filters.user, 'userId')"
          :placeholder="t('usage.filter.all')"
          :search-placeholder="t('usage.filter.userSearch')"
          :empty-text="t('usage.filter.userSearch')"
          :loading="users.loading"
          remote
          clearable
          data-test="user-filter"
          @search="searchUsers"
          @update:model-value="(v) => emit('apply', { user: num(v), key: null })"
        />
      </template>
    </QueryField>
    <QueryField :label="t('usage.filter.key')">
      <template #default="{ id }">
        <GxSelect
          :id="id"
          :aria-label="t('usage.filter.key')"
          :model-value="filters.key"
          :options="withPicked(keys, filters.key, 'keyId')"
          :placeholder="t('usage.filter.all')"
          :loading="keys.loading"
          remote
          clearable
          data-test="key-filter"
          @search="searchKeys"
          @update:model-value="(v) => emit('apply', { key: num(v) })"
        />
      </template>
    </QueryField>
    <QueryField :label="t('usage.filter.account')">
      <template #default="{ id }">
        <GxSelect
          :id="id"
          :aria-label="t('usage.filter.account')"
          :model-value="filters.account"
          :options="withPicked(accounts, filters.account, 'accountId')"
          :placeholder="t('usage.filter.all')"
          :loading="accounts.loading"
          remote
          clearable
          data-test="account-filter"
          @search="searchAccounts"
          @update:model-value="(v) => emit('apply', { account: num(v) })"
        />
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
          <GxInput :id="id" :model-value="filters.model" :placeholder="t('usage.filter.modelPlaceholder')" autocomplete="off" @update:model-value="(v) => emit('draft', { model: String(v) })" />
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
import { computed, onBeforeUnmount, onMounted, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { searchUsageAccounts, searchUsageApiKeys, searchUsageUsers } from '@/api/usageRecords'
import { GxDateRangePicker, GxInput, GxSelect } from '@/components/base'
import { decodeEntities, QueryField, QueryFilter } from '@/components/house'
import { effectiveRange, type PlatformUsageFilterValues } from './usageFilters'

/**
 * The filter bar of the platform-wide call list (platform administrator). User, key and account are looked
 * up on the server as one types (upstream's own search endpoints); a user narrows the keys offered.
 */
const props = defineProps<{
  /** The draft of the list page (useListPage `filters`). */
  filters: PlatformUsageFilterValues
}>()
const emit = defineEmits<{
  (e: 'search'): void
  (e: 'reset'): void
  /** Commit these fields (and the rest of the draft) now. */
  (e: 'apply', patch: Record<string, unknown>): void
  /** Edit the draft only; 搜索 commits it. */
  (e: 'draft', patch: Record<string, unknown>): void
}>()
const { t } = useI18n()

const range = computed(() => effectiveRange(props.filters.range))
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)

type Option = { value: number; label: string }
interface Lookup {
  loading: boolean
  rows: Option[]
  /** Every name seen so far, by id. */
  names: Record<number, string>
  controller: AbortController | null
}
const lookup = (): Lookup => ({ loading: false, rows: [], names: {}, controller: null })
const users = reactive(lookup())
const keys = reactive(lookup())
const accounts = reactive(lookup())

/** Only the latest search of a field writes its options. */
async function run(state: Lookup, fetch: (signal: AbortSignal) => Promise<Option[]>): Promise<void> {
  state.controller?.abort()
  const mine = (state.controller = new AbortController())
  state.loading = true
  try {
    const rows = await fetch(mine.signal)
    if (mine.signal.aborted) return
    state.rows = rows
    for (const r of rows) state.names[r.value] = r.label
  } catch {
    if (!mine.signal.aborted) state.rows = []
  } finally {
    if (!mine.signal.aborted) state.loading = false
  }
}

// The user search answers nothing for an empty keyword (the endpoint's rule): the field says to type.
const searchUsers = (q: string) =>
  run(users, async (signal) => (q ? (await searchUsageUsers(q, signal)).map((u) => ({ value: u.id, label: u.deleted ? t('usage.filter.userDeleted', { email: u.email }) : u.email })) : []))
const searchKeys = (q: string) =>
  run(keys, async (signal) => (await searchUsageApiKeys(props.filters.user, q, signal)).map((k) => ({ value: k.id, label: decodeEntities(k.name) })))
const searchAccounts = (q: string) => run(accounts, async (signal) => (await searchUsageAccounts(q, signal)).map((a) => ({ value: a.id, label: a.name })))

onMounted(() => void searchAccounts(''))
// The keys offered are those of the picked user (any user's while none is picked).
watch(() => props.filters.user, () => void searchKeys(''), { immediate: true })
onBeforeUnmount(() => [users, keys, accounts].forEach((s) => s.controller?.abort()))

/**
 * A picked id the current search result does not hold still shows as picked: by the name it had in an
 * earlier result, or by its id (a deep link).
 */
function withPicked(state: Lookup, picked: number | null, labelKey: string): Option[] {
  if (picked === null || state.rows.some((r) => r.value === picked)) return state.rows
  return [{ value: picked, label: state.names[picked] ?? t(`usage.filter.${labelKey}`, { id: picked }) }, ...state.rows]
}

const all = { value: '', label: t('usage.filter.all') }
const streamChoices = computed(() => [all, { value: '1', label: t('usage.kind.stream') }, { value: '0', label: t('usage.filter.notStream') }])
const billingChoices = computed(() => [all, { value: '0', label: t('usage.billing.balance') }, { value: '1', label: t('usage.billing.subscription') }])
</script>

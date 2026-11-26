<template>
  <FitFilterBar :fields="fields" data-test="platform-filter" @search="onSearch" @reset="emit('reset')">
    <template #field-time>
      <InstantRangePicker :model-value="filters.time" @update:model-value="(v) => draft({ time: v })" />
    </template>
    <template #field-user>
      <GxSelect
        :aria-label="t('usageAll.filter.user')"
        :model-value="filters.user"
        :options="withPicked(users, filters.user, 'userId')"
        :placeholder="t('usageAll.filter.user')"
        :search-placeholder="t('usageAll.filter.userSearch')"
        :empty-text="t('usageAll.filter.userSearch')"
        :loading="users.loading"
        remote
        clearable
        data-test="user-filter"
        @search="searchUsers"
        @update:model-value="(v) => draft({ user: num(v), key: null })"
      />
    </template>
    <template #field-team>
      <GxSelect
        :aria-label="t('usageAll.filter.team')"
        :model-value="filters.team"
        :options="teamOptions"
        :placeholder="t('usageAll.filter.team')"
        searchable="auto"
        clearable
        data-test="team-filter"
        @update:model-value="(v) => draft({ team: num(v) })"
      >
        <template #selected="{ option }">{{ plainTeam(option) }}</template>
      </GxSelect>
    </template>
    <template #field-model>
      <GxInput :model-value="filters.model" :placeholder="t('usageAll.filter.model')" :aria-label="t('usageAll.filter.model')" autocomplete="off" data-test="model-filter" @update:model-value="(v) => draft({ model: String(v) })" />
    </template>
    <template #field-key>
      <GxSelect
        :aria-label="t('usageAll.filter.key')"
        :model-value="filters.key"
        :options="withPicked(keys, filters.key, 'keyId')"
        :placeholder="t('usageAll.filter.key')"
        :loading="keys.loading"
        remote
        clearable
        data-test="key-filter"
        @search="searchKeys"
        @update:model-value="(v) => draft({ key: num(v) })"
      />
    </template>
    <template #field-account>
      <GxSelect
        :aria-label="t('usageAll.filter.account')"
        :model-value="filters.account"
        :options="withPicked(accounts, filters.account, 'accountId')"
        :placeholder="t('usageAll.filter.account')"
        :loading="accounts.loading"
        remote
        clearable
        data-test="account-filter"
        @search="searchAccounts"
        @update:model-value="(v) => draft({ account: num(v) })"
      />
    </template>
    <template #field-group>
      <GxSelect
        :aria-label="t('usageAll.filter.group')"
        :model-value="filters.group"
        :options="groupOptions"
        :placeholder="t('usageAll.filter.group')"
        searchable="auto"
        clearable
        data-test="group-filter"
        @update:model-value="(v) => draft({ group: num(v) })"
      />
    </template>
    <template #field-request>
      <GxInput :model-value="filters.request" :placeholder="t('usageAll.filter.request')" :aria-label="t('usageAll.filter.request')" autocomplete="off" data-test="request-filter" @update:model-value="(v) => draft({ request: String(v) })" />
    </template>
    <template #field-ip>
      <GxInput
        :model-value="filters.ip"
        :placeholder="t('usageAll.filter.ip')"
        :aria-label="t('usageAll.filter.ip')"
        :error="ipInvalid ? t('usageAll.filter.ipInvalid') : undefined"
        autocomplete="off"
        data-test="ip-filter"
        @update:model-value="(v) => draft({ ip: String(v) })"
      />
    </template>
    <template #field-type>
      <GxSelect :aria-label="t('usageAll.filter.type')" :model-value="filters.type || null" :options="typeOptions" :placeholder="t('usageAll.filter.type')" :searchable="false" clearable data-test="type-filter" @update:model-value="(v) => draft({ type: choice<V['type']>(v) })" />
    </template>
    <template #field-billing>
      <GxSelect :aria-label="t('usageAll.filter.billing')" :model-value="filters.billing || null" :options="billingOptions" :placeholder="t('usageAll.filter.billing')" :searchable="false" clearable data-test="billing-filter" @update:model-value="(v) => draft({ billing: choice<V['billing']>(v) })" />
    </template>
    <template #field-mode>
      <GxSelect :aria-label="t('usageAll.filter.mode')" :model-value="filters.mode || null" :options="modeOptions" :placeholder="t('usageAll.filter.mode')" :searchable="false" clearable data-test="mode-filter" @update:model-value="(v) => draft({ mode: choice<V['mode']>(v) })" />
    </template>
    <template #field-mismatch>
      <GxSelect :aria-label="t('usageAll.filter.mismatch')" :model-value="filters.mismatch || null" :options="mismatchOptions" :placeholder="t('usageAll.filter.mismatch')" :searchable="false" clearable data-test="mismatch-filter" @update:model-value="(v) => draft({ mismatch: choice<V['mismatch']>(v) })" />
    </template>
    <template #field-duration>
      <BoundsField :name="t('usageAll.filter.duration')" :min="filters.dur_min" :max="filters.dur_max" :unit="t('usageAll.filter.ms')" data-test="duration-filter" @update:min="(v) => draft({ dur_min: v })" @update:max="(v) => draft({ dur_max: v })" />
    </template>
    <template #field-ttft>
      <BoundsField :name="t('usageAll.filter.ttft')" :min="filters.ttft_min" :max="filters.ttft_max" :unit="t('usageAll.filter.ms')" data-test="ttft-filter" @update:min="(v) => draft({ ttft_min: v })" @update:max="(v) => draft({ ttft_max: v })" />
    </template>
    <template #field-tokens>
      <BoundsField :name="t('usageAll.filter.tokens')" :min="filters.tok_min" :max="filters.tok_max" data-test="tokens-filter" @update:min="(v) => draft({ tok_min: v })" @update:max="(v) => draft({ tok_max: v })" />
    </template>
  </FitFilterBar>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { listAllGroups } from '@/api/team'
import { searchUsageAccounts, searchUsageApiKeys, searchUsageUsers } from '@/api/usageRecords'
import { GxInput, GxSelect } from '@/components/base'
import { decodeEntities } from '@/components/house'
import { buildTeamTree, flattenTree } from '@/components/house/teamTree'
import { useAsyncResource } from '@/composables/useAsyncResource'
import { useTeamScope } from '@/composables/useTeamScope'
import BoundsField from './BoundsField.vue'
import FitFilterBar from './FitFilterBar.vue'
import type { FitField } from './fitFilter'
import InstantRangePicker from './InstantRangePicker.vue'
import { badBound, BILLING_MODE_VALUES, REQUEST_TYPE_VALUES, type PlatformUsageFilterValues } from './usageFilters'

/**
 * The filter bar of the platform call list (AIStack's call-details filters): every field edits the draft and
 * only 搜索 applies it. The fields come in AIStack's order; the row shows as many as fit, the rest are under
 * 更多筛选. User, key and account are looked up on the server as one types; a user narrows the keys offered.
 */
const props = defineProps<{
  /** The draft of the list page (useListPage `filters`). */
  filters: PlatformUsageFilterValues
  /** The filters the list was fetched with (useListPage `applied`). */
  applied: PlatformUsageFilterValues
}>()
const emit = defineEmits<{
  (e: 'search'): void
  (e: 'reset'): void
  /** Edit the draft only; 搜索 commits it. */
  (e: 'draft', patch: Partial<PlatformUsageFilterValues>): void
}>()
const { t } = useI18n()

type V = PlatformUsageFilterValues
const draft = (patch: Partial<V>) => emit('draft', patch)
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)
/** A cleared select is the field's '' (no filter); the options hold only the field's own values. */
const choice = <T extends string>(v: unknown): T => (v === null || v === undefined ? '' : String(v)) as T

const IP = /^(\d{1,3}(\.\d{1,3}){3}|[0-9a-fA-F]{0,4}(:[0-9a-fA-F]{0,4}){2,7}(:\d{1,3}(\.\d{1,3}){3})?)$/
const ipInvalid = computed(() => props.filters.ip.trim() !== '' && !IP.test(props.filters.ip.trim()))
const boundsInvalid = computed(() =>
  (['dur', 'ttft', 'tok'] as const).some((k) => {
    const lo = props.filters[`${k}_min`]
    const hi = props.filters[`${k}_max`]
    return badBound(lo) || badBound(hi) || (lo !== null && hi !== null && lo > hi)
  })
)
/** A malformed address or a bad range stays in the draft, outlined red, instead of a 400 from the server. */
function onSearch(): void {
  if (ipInvalid.value || boundsInvalid.value) return
  emit('search')
}

// What is in force is the applied query: the 更多筛选 count follows it, not what is being typed.
const f = computed(() => props.applied)
const fields = computed<FitField[]>(() => [
  { key: 'time', span: 2, active: !!(f.value.time.from || f.value.time.to) },
  { key: 'user', active: f.value.user !== null },
  { key: 'team', active: f.value.team !== null },
  { key: 'model', active: f.value.model.trim() !== '' },
  { key: 'key', active: f.value.key !== null },
  { key: 'account', active: f.value.account !== null },
  { key: 'group', active: f.value.group !== null },
  { key: 'request', active: f.value.request.trim() !== '' },
  { key: 'ip', active: f.value.ip.trim() !== '' },
  { key: 'type', active: f.value.type !== '' },
  { key: 'billing', active: f.value.billing !== '' },
  { key: 'mode', active: f.value.mode !== '' },
  { key: 'mismatch', active: f.value.mismatch !== '' },
  { key: 'duration', active: f.value.dur_min !== null || f.value.dur_max !== null },
  { key: 'ttft', active: f.value.ttft_min !== null || f.value.ttft_max !== null },
  { key: 'tokens', active: f.value.tok_min !== null || f.value.tok_max !== null }
])

/* ---- teams and groups: read once ---- */
const scope = useTeamScope()
const teamOptions = computed(() => flattenTree(buildTeamTree(scope.teams.value)).map(({ team, level }) => ({ value: team.id, label: `${'　'.repeat(level)}${team.name}（${team.code}）` })))
const plainTeam = (option: unknown): string => String((option as { label?: string } | null)?.label ?? t('usageAll.filter.team')).trim()
const groups = useAsyncResource((signal) => listAllGroups(signal))
const groupOptions = computed(() => {
  const rows = (groups.data.value ?? []).map((g) => ({ value: g.id, label: g.name }))
  const picked = props.filters.group
  return picked === null || rows.some((r) => r.value === picked) ? rows : [{ value: picked, label: `#${picked}` }, ...rows]
})

/* ---- server lookups ---- */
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

const typeOptions = computed(() => REQUEST_TYPE_VALUES.map((v) => ({ value: v, label: t(`usage.kind.${v}`) })))
const billingOptions = computed(() => [
  { value: '0', label: t('usage.billing.balance') },
  { value: '1', label: t('usage.billing.subscription') }
])
const modeOptions = computed(() => BILLING_MODE_VALUES.map((v) => ({ value: v, label: t(`usage.mode.${v}`) })))
const mismatchOptions = computed(() => [
  { value: '1', label: t('usageAll.filter.mismatchYes') },
  { value: '0', label: t('usageAll.filter.mismatchNo') }
])
</script>

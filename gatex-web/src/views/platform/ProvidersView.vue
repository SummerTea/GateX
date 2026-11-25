<template>
  <Page>
    <PageHeader>
      <template #actions>
        <a :href="CONSOLE_URL" class="inline-flex h-ctl items-center gap-1 rounded px-2 text-body text-brand-500 hover:text-brand-600" data-test="providers-console-link">
          {{ t('platform.providers.console') }}
          <GxIcon name="externalLink" size="12px" />
        </a>
        <GxButton variant="primary" data-test="provider-create" @click="openCreate">
          <template #icon><GxIcon name="plus" /></template>
          {{ t('platform.providers.create') }}
        </GxButton>
      </template>
    </PageHeader>

    <QueryFilter @search="list.search" @reset="list.reset()">
      <QueryField :label="t('platform.providers.filter.search')">
        <template #default="{ id }">
          <GxInput :id="id" v-model="list.filters.search" :placeholder="t('platform.providers.filter.searchPlaceholder')" autocomplete="off" />
        </template>
      </QueryField>
      <QueryField :label="t('platform.providers.filter.platform')">
        <template #default="{ id }">
          <GxSelect :id="id" :model-value="list.filters.platform" :options="platformOptions" :searchable="false" @update:model-value="(v) => list.apply({ platform: v as PlatformFilter })" />
        </template>
      </QueryField>
      <QueryField :label="t('platform.providers.filter.status')">
        <template #default="{ id }">
          <GxSelect :id="id" :model-value="list.filters.status" :options="statusOptions" :searchable="false" @update:model-value="(v) => list.apply({ status: v as StatusFilter })" />
        </template>
      </QueryField>
      <QueryField :label="t('platform.providers.filter.group')">
        <template #default="{ id }">
          <GxSelect :id="id" :model-value="list.filters.group" :options="groupOptions" :searchable="false" @update:model-value="(v) => list.apply({ group: v === null ? '' : String(v) })" />
        </template>
      </QueryField>
      <template #more>
        <QueryField :label="t('platform.providers.filter.type')" :active="list.applied.value.type !== ''">
          <template #default="{ id }">
            <GxSelect :id="id" :model-value="list.filters.type" :options="typeOptions" :searchable="false" @update:model-value="(v) => list.apply({ type: v as TypeFilter })" />
          </template>
        </QueryField>
      </template>
    </QueryFilter>

    <RowActionsProvider>
      <div class="overflow-hidden rounded-lg border border-border bg-surface" :class="refreshing && 'opacity-60'" :aria-busy="list.loading.value" data-focus-fallback tabindex="-1" data-test="providers-table">
        <GxDataTable
          :columns="columns"
          :data="list.items.value"
          :loading="initialLoading"
          row-key="id"
          server-side-sort
          :default-sort-key="list.sort.value.by"
          :default-sort-order="list.sort.value.order"
          @sort="(k, o) => list.setSort(k, o)"
        >
          <template #cell-name="{ row }">
            <span class="block max-w-[180px] truncate font-medium text-fg" :title="row.name">{{ row.name }}</span>
          </template>
          <template #cell-kind="{ row }">
            <span class="whitespace-nowrap text-fg">{{ platformName(row.platform) }}</span>
            <span class="block text-caption text-fg-muted">{{ typeName(row.type) }}</span>
          </template>
          <template #cell-status="{ row }">
            <div class="space-y-0.5" data-test="row-status">
              <GxStatusBadge :status="badgeOf(runtimeOf(row).kind)" :label="t(`platform.providers.runtime.${runtimeOf(row).kind}`)" />
              <span v-if="runtimeOf(row).until" class="block text-caption tabular-nums text-fg-muted" data-test="row-until">{{ t('platform.providers.until', { time: formatDateTime(runtimeOf(row).until) }) }}</span>
              <span v-if="row.temp_unschedulable_reason && runtimeOf(row).kind === 'temp_unschedulable'" class="block max-w-[200px] truncate text-caption text-fg-muted" :title="row.temp_unschedulable_reason">{{ row.temp_unschedulable_reason }}</span>
              <GxTag v-for="m in modelLimits(row)" :key="m.model" tone="warning" class="mr-1" data-test="model-limit" :title="t('platform.providers.until', { time: formatDateTime(m.until) })">{{ m.model }}</GxTag>
              <span v-if="row.error_message" class="block max-w-[220px] truncate text-caption text-danger-500" :title="row.error_message" data-test="row-error">{{ row.error_message }}</span>
            </div>
          </template>
          <template #cell-schedulable="{ row }">
            <GxToggle :model-value="row.schedulable" :disabled="busy.has(row.id)" :aria-label="t('platform.providers.schedulableOf', { name: row.name })" data-test="row-schedulable" @update:model-value="(v) => toggleSchedulable(row, v)" />
          </template>
          <template #cell-groups="{ row }">
            <div v-if="row.groups?.length" class="flex max-w-[200px] flex-wrap gap-1" data-test="row-groups">
              <GxTag v-for="g in row.groups.slice(0, 2)" :key="g.id">{{ g.name }}</GxTag>
              <GxTag v-if="row.groups.length > 2" :title="row.groups.slice(2).map((g: AccountGroup) => g.name).join('、')">+{{ row.groups.length - 2 }}</GxTag>
            </div>
            <span v-else class="text-fg-muted" data-test="row-no-group">{{ t('platform.providers.noGroup') }}</span>
          </template>
          <template #cell-priority="{ row }"><span class="tabular-nums">{{ row.priority }}</span></template>
          <template #cell-concurrency="{ row }"><span class="whitespace-nowrap tabular-nums">{{ row.current_concurrency ?? 0 }} / {{ row.concurrency }}</span></template>
          <template #cell-load_factor="{ row }"><span class="tabular-nums">{{ row.load_factor || '-' }}</span></template>
          <template #cell-last_used_at="{ row }">
            <span v-if="row.last_used_at" class="tabular-nums">{{ formatDateTime(row.last_used_at) }}</span>
            <span v-else class="text-fg-muted">{{ t('platform.providers.neverUsed') }}</span>
          </template>
          <template #cell-actions="{ row }">
            <RowActions :inline="{ key: 'edit', label: t('platform.providers.edit') }" :items="menuItems(row)" :handler="(k) => onAction(k, row)" />
          </template>
          <template #empty>
            <TableEmpty :error="list.error.value" :filtered="list.filtered.value" :title="t('platform.providers.empty')" :action-text="t('platform.providers.create')" @retry="list.reload" @reset="list.reset()" @action="openCreate" />
          </template>
        </GxDataTable>
        <GxPagination v-if="list.total.value > 0" :total="list.total.value" :page="list.page.value" :page-size="list.pageSize.value" @update:page="list.setPage" @update:page-size="list.setPageSize" />
      </div>
    </RowActionsProvider>

    <ProviderFormDrawer :show="formOpen" :editing="editing" :groups="groups.data.value ?? []" :groups-error="groups.error.value" @close="closeForm" @saved="onSaved" @retry-groups="groups.reload" />
    <ProviderTestDialog :show="!!testing" :account="testing" @close="testing = null" @done="list.reload" />
  </Page>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ACCOUNT_SORTS, clearAccountError, deleteAccount, listAccounts, setAccountSchedulable, type AccountGroup, type ProviderAccount } from '@/api/accounts'
import { errorMessage } from '@/api/errors'
import { listAllGroups } from '@/api/team'
import { GxButton, GxDataTable, GxInput, GxPagination, GxSelect, GxStatusBadge, GxTag, GxToggle, useToast, type Column } from '@/components/base'
import { formatDateTime, Page, PageHeader, QueryField, QueryFilter, RowActions, RowActionsProvider, TableEmpty, type RowMenuItem } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { useAsyncResource } from '@/composables/useAsyncResource'
import { enumField, textField } from '@/composables/listFields'
import { useListPage } from '@/composables/useListPage'
import { ACCOUNT_TYPES, CONSOLE_URL, PLATFORMS, platformName, STATUS_FILTERS, typeName } from './providers/labels'
import ProviderFormDrawer from './providers/ProviderFormDrawer.vue'
import ProviderTestDialog from './providers/ProviderTestDialog.vue'
import { isFullForm } from './providers/providerForm'
import { badgeOf, hasClearable, modelLimits, runtimeOf } from './providers/providerStatus'

const { t } = useI18n()
const toast = useToast()

type PlatformFilter = (typeof PLATFORMS)[number] | ''
type TypeFilter = (typeof ACCOUNT_TYPES)[number] | ''
type StatusFilter = (typeof STATUS_FILTERS)[number] | ''

const groups = useAsyncResource((signal) => listAllGroups(signal))

const list = useListPage({
  fields: {
    search: textField('', { maxLength: 100 }),
    platform: enumField(PLATFORMS),
    type: enumField(ACCOUNT_TYPES),
    status: enumField(STATUS_FILTERS),
    group: textField('', { maxLength: 12 })
  },
  sort: { allowed: ACCOUNT_SORTS, default: { by: 'name', order: 'asc' } },
  // Server side: search (name substring), platform, type, status (runtime ones included), group, sort, page, page_size.
  fetch: async ({ page, pageSize, filters, sort, signal }) => {
    const group = /^(\d+|ungrouped)$/.test(filters.group) ? filters.group : ''
    const res = await listAccounts(
      { page, page_size: pageSize, search: filters.search.trim(), platform: filters.platform, type: filters.type, status: filters.status, group, sort_by: sort.by, sort_order: sort.order },
      signal
    )
    return { items: res.items, total: res.total }
  }
})

const initialLoading = computed(() => list.loading.value && list.items.value.length === 0)
const refreshing = computed(() => list.loading.value && list.items.value.length > 0)

const columns = computed<Column[]>(() => [
  { key: 'name', label: t('platform.providers.col.name'), sortable: true },
  { key: 'kind', label: t('platform.providers.col.kind') },
  { key: 'status', label: t('platform.providers.col.status'), sortable: true },
  { key: 'schedulable', label: t('platform.providers.col.schedulable') },
  { key: 'groups', label: t('platform.providers.col.groups') },
  { key: 'priority', label: t('platform.providers.col.priority'), sortable: true, class: 'text-right' },
  { key: 'concurrency', label: t('platform.providers.col.concurrency'), class: 'text-right' },
  { key: 'load_factor', label: t('platform.providers.col.loadFactor'), class: 'text-right' },
  { key: 'last_used_at', label: t('platform.providers.col.lastUsed'), sortable: true },
  { key: 'actions', label: t('team.col.actions'), class: 'w-[132px] min-w-[132px] text-right' }
])

const all = computed(() => ({ value: '', label: t('keys.filter.all') }))
const platformOptions = computed(() => [all.value, ...PLATFORMS.map((p) => ({ value: p, label: platformName(p) }))])
const typeOptions = computed(() => [all.value, ...ACCOUNT_TYPES.map((p) => ({ value: p, label: typeName(p) }))])
const statusOptions = computed(() => [all.value, ...STATUS_FILTERS.map((s) => ({ value: s, label: t(`platform.providers.runtime.${s}`) }))])
const groupOptions = computed(() => [all.value, { value: 'ungrouped', label: t('platform.providers.noGroup') }, ...(groups.data.value ?? []).map((g) => ({ value: String(g.id), label: g.name }))])

/** Rows whose schedulable switch is waiting for its answer. */
const busy = reactive(new Set<number>())

/** The server's answer is the account as it is now: the row takes it as it is. */
function patchRow(a: ProviderAccount): void {
  const i = list.items.value.findIndex((x) => x.id === a.id)
  if (i !== -1) list.items.value[i] = a
}

async function toggleSchedulable(row: ProviderAccount, on: boolean): Promise<void> {
  if (busy.has(row.id)) return
  busy.add(row.id)
  try {
    patchRow(await setAccountSchedulable(row.id, on))
  } catch (e) {
    toast.error(errorMessage(e))
    // Whatever happened, the switch shows what the server holds.
    await list.reload()
  } finally {
    busy.delete(row.id)
  }
}

function menuItems(row: ProviderAccount): RowMenuItem[] {
  const clearable = hasClearable(row)
  const n = row.groups?.length ?? 0
  return [
    { key: 'test', label: t('platform.providers.test.action'), confirm: false },
    { key: 'clear', label: t('platform.providers.clearError'), confirm: false, disabled: !clearable, title: clearable ? undefined : t('platform.providers.nothingToClear') },
    { key: 'sep', label: '', divider: true },
    {
      key: 'delete',
      label: t('platform.providers.delete'),
      danger: true,
      confirm: {
        title: t('platform.providers.delete'),
        // An account the form cannot create can only be added again in the console.
        message: [n > 0 ? t('platform.providers.deleteMessage', { name: row.name, n }) : t('platform.providers.deleteMessageNoGroup', { name: row.name }), isFullForm(row) ? '' : t('platform.providers.deleteConsoleNote'), t('platform.providers.deleteAsk')].filter(Boolean).join('')
      }
    }
  ]
}

const formOpen = ref(false)
const editing = ref<ProviderAccount | null>(null)
const testing = ref<ProviderAccount | null>(null)

function openCreate(): void {
  editing.value = null
  formOpen.value = true
}

function closeForm(): void {
  formOpen.value = false
}

async function onSaved(): Promise<void> {
  formOpen.value = false
  await list.reload()
}

async function onAction(key: string, row: ProviderAccount): Promise<void> {
  try {
    if (key === 'edit') {
      editing.value = row
      formOpen.value = true
    } else if (key === 'test') {
      testing.value = row
    } else if (key === 'clear') {
      patchRow(await clearAccountError(row.id))
      toast.success(t('platform.providers.cleared'))
    } else if (key === 'delete') {
      await deleteAccount(row.id)
      toast.success(t('platform.providers.deleted'))
      await list.reload()
    }
  } catch (e) {
    toast.error(errorMessage(e))
    await list.reload()
  }
}
</script>

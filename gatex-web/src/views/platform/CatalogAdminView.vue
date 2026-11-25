<template>
  <Page>
    <PageHeader>
      <template #actions>
        <GxButton variant="primary" data-test="catalog-create" @click="openCreate">
          <template #icon><GxIcon name="plus" /></template>
          {{ t('catalogAdmin.create') }}
        </GxButton>
      </template>
    </PageHeader>

    <QueryFilter @search="list.search" @reset="list.reset()">
      <QueryField :label="t('catalogAdmin.filter.search')">
        <template #default="{ id }">
          <GxInput :id="id" v-model="list.filters.search" :placeholder="t('catalogAdmin.filter.searchPlaceholder')" autocomplete="off" />
        </template>
      </QueryField>
      <QueryField :label="t('catalogAdmin.filter.platform')">
        <template #default="{ id }">
          <GxSelect :id="id" :model-value="list.filters.platform" :options="platformOptions" :searchable="false" @update:model-value="(v) => list.apply({ platform: v as PlatformFilter })" />
        </template>
      </QueryField>
      <QueryField :label="t('catalogAdmin.filter.status')">
        <template #default="{ id }">
          <GxSelect :id="id" :model-value="list.filters.status" :options="statusOptions" :searchable="false" @update:model-value="(v) => list.apply({ status: v as StatusFilter })" />
        </template>
      </QueryField>
    </QueryFilter>

    <RowActionsProvider>
      <div class="overflow-hidden rounded-lg border border-border bg-surface" :class="refreshing && 'opacity-60'" :aria-busy="list.loading.value" data-focus-fallback tabindex="-1" data-test="catalog-table">
        <GxDataTable :columns="columns" :data="list.items.value" :loading="initialLoading" row-key="id">
          <template #cell-model="{ row }">
            <span class="block max-w-[240px] truncate font-medium text-fg" :title="row.code" data-test="row-code">{{ row.code }}</span>
            <span v-if="row.version?.display_name && row.version.display_name !== row.code" class="block max-w-[240px] truncate text-caption text-fg-muted">{{ row.version.display_name }}</span>
          </template>
          <template #cell-platform="{ row }">
            <span class="whitespace-nowrap">{{ platformName(row.platform) }}</span>
          </template>
          <template #cell-price="{ row }">
            <span class="whitespace-nowrap tabular-nums" data-test="row-price">
              <template v-if="priceOf(row).kind === 'token'">{{ t('catalogAdmin.price.token', { input: priceOf(row).input, output: priceOf(row).output }) }}</template>
              <template v-else-if="priceOf(row).kind === 'request'">{{ t('catalogAdmin.price.request', { price: priceOf(row).request }) }}</template>
              <span v-else class="text-fg-muted">{{ t('catalogAdmin.price.none') }}</span>
            </span>
          </template>
          <template #cell-sources="{ row }">
            <span v-if="sourcesOf(row).length" class="inline-flex items-center gap-1.5 whitespace-nowrap tabular-nums" :title="sourcesTitle(row)" data-test="row-sources">
              <span :class="['inline-block h-2 w-2 rounded-full', sourcesDot(row)]"></span>
              {{ t('catalogAdmin.sourcesTitle', { healthy: healthyCount(row), total: sourcesOf(row).length }) }}
            </span>
            <span v-else class="text-fg-muted" data-test="row-sources">{{ t('catalogAdmin.noSources') }}</span>
          </template>
          <template #cell-status="{ row }">
            <div class="flex items-center gap-1.5" data-test="row-status">
              <GxStatusBadge :status="statusBadge(row.status)" :label="t(`catalogAdmin.status.${row.status}`)" />
              <GxTag v-if="row.pending_draft" tone="brand" data-test="row-pending">{{ t('catalogAdmin.pending') }}</GxTag>
              <GxTag v-if="row.access === 'granted'" data-test="row-access">{{ t('catalogAdmin.access.granted') }}</GxTag>
            </div>
          </template>
          <template #cell-updated="{ row }">
            <span class="whitespace-nowrap tabular-nums">{{ formatDateTime(row.updated_at) }}</span>
          </template>
          <template #cell-actions="{ row }">
            <RowActions :inline="{ key: 'edit', label: t('catalogAdmin.edit') }" :items="menuItems(row)" :handler="(k) => onAction(k, row)" />
          </template>
          <template #empty>
            <TableEmpty :error="list.error.value" :filtered="list.filtered.value" :title="t('catalogAdmin.empty')" :action-text="t('catalogAdmin.create')" @retry="list.reload" @reset="list.reset()" @action="openCreate" />
          </template>
        </GxDataTable>
        <GxPagination v-if="list.total.value > 0" :total="list.total.value" :page="list.page.value" :page-size="list.pageSize.value" @update:page="list.setPage" @update:page-size="list.setPageSize" />
      </div>
    </RowActionsProvider>

    <CatalogModelDrawer :show="drawerOpen" :editing-id="editingId" @close="drawerOpen = false" @saved="onSaved" />
  </Page>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { deleteCatalogModel, listCatalogModels, setCatalogAccess, setCatalogListed, type CatalogAccess, type CatalogListItem, type CatalogSource, type CatalogStatus } from '@/api/catalog'
import { errorKey, errorMessage } from '@/api/errors'
import { GxButton, GxDataTable, GxInput, GxPagination, GxSelect, GxStatusBadge, GxTag, useToast, type Column } from '@/components/base'
import { formatDateTime, Page, PageHeader, QueryField, QueryFilter, RowActions, RowActionsProvider, TableEmpty, type RowMenuItem } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { enumField, textField } from '@/composables/listFields'
import { useListPage } from '@/composables/useListPage'
import CatalogModelDrawer from './catalog/CatalogModelDrawer.vue'
import { priceSummary } from './catalog/catalogForm'
import { PLATFORMS, platformName } from './providers/labels'

const { t } = useI18n()
const toast = useToast()

const STATUSES = ['draft', 'published', 'delisted'] as const
type PlatformFilter = (typeof PLATFORMS)[number] | ''
type StatusFilter = CatalogStatus | ''

const list = useListPage({
  fields: {
    search: textField('', { maxLength: 100 }),
    platform: enumField(PLATFORMS),
    status: enumField(STATUSES)
  },
  fetch: async ({ page, pageSize, filters, signal }) => {
    const res = await listCatalogModels({ page, page_size: pageSize, search: filters.search.trim(), platform: filters.platform, status: filters.status }, signal)
    return { items: res.items, total: res.total }
  }
})

const initialLoading = computed(() => list.loading.value && list.items.value.length === 0)
const refreshing = computed(() => list.loading.value && list.items.value.length > 0)

const columns = computed<Column[]>(() => [
  { key: 'model', label: t('catalogAdmin.col.model') },
  { key: 'platform', label: t('catalogAdmin.col.platform') },
  { key: 'price', label: t('catalogAdmin.col.price') },
  { key: 'sources', label: t('catalogAdmin.col.sources') },
  { key: 'status', label: t('catalogAdmin.col.status') },
  { key: 'updated', label: t('catalogAdmin.col.updated') },
  { key: 'actions', label: t('catalogAdmin.col.actions'), class: 'w-[132px] min-w-[132px] text-right' }
])

const all = computed(() => ({ value: '', label: t('keys.filter.all') }))
const platformOptions = computed(() => [all.value, ...PLATFORMS.map((p) => ({ value: p, label: platformName(p) }))])
const statusOptions = computed(() => [all.value, ...STATUSES.map((s) => ({ value: s, label: t(`catalogAdmin.status.${s}`) }))])

const priceOf = (row: CatalogListItem) => priceSummary(row.version)
const sourcesOf = (row: CatalogListItem): CatalogSource[] => row.version?.sources ?? []
const healthyCount = (row: CatalogListItem): number => sourcesOf(row).filter((s) => s.enabled && s.health === 'healthy').length

function sourcesDot(row: CatalogListItem): string {
  const n = healthyCount(row)
  if (n === 0) return 'bg-danger-500'
  return n === sourcesOf(row).length ? 'bg-success-500' : 'bg-warning-500'
}

/** One line per source: account, upstream model, health. */
function sourcesTitle(row: CatalogListItem): string {
  return sourcesOf(row)
    .map((s) => `${s.account_name || `#${s.account_id}`} · ${s.upstream_model} · ${t(`catalogAdmin.health.${s.health}`)}${s.enabled ? '' : ` · ${t('catalogAdmin.sourceOff')}`}`)
    .join('\n')
}

function statusBadge(s: CatalogStatus): string {
  return s === 'published' ? 'success' : s === 'delisted' ? 'inactive' : 'neutral'
}

/** Access is the model's, applied at once (not a draft change): its own action, confirmed. */
function menuItems(row: CatalogListItem): RowMenuItem[] {
  const next: CatalogAccess = row.access === 'granted' ? 'all' : 'granted'
  const items: RowMenuItem[] = [
    { key: `access-${next}`, label: t(`catalogAdmin.setAccess.${next}`), confirm: { title: t(`catalogAdmin.setAccess.${next}`), message: t(`catalogAdmin.accessMessage.${next}`, { code: row.code }) } }
  ]
  if (row.status === 'published') items.push({ key: 'delist', label: t('catalogAdmin.delist'), confirm: { title: t('catalogAdmin.delist'), message: t('catalogAdmin.delistMessage', { code: row.code }) } })
  if (row.status === 'delisted') items.push({ key: 'relist', label: t('catalogAdmin.relist'), confirm: false })
  if (row.status === 'draft' && !row.code_locked) {
    items.push({ key: 'delete', label: t('catalogAdmin.delete'), danger: true, confirm: { title: t('catalogAdmin.delete'), message: t('catalogAdmin.deleteMessage', { code: row.code }) } })
  }
  return items
}

const drawerOpen = ref(false)
const editingId = ref<number | null>(null)

function openCreate(): void {
  editingId.value = null
  drawerOpen.value = true
}

async function onSaved(): Promise<void> {
  drawerOpen.value = false
  await list.reload()
}

async function onAction(key: string, row: CatalogListItem): Promise<void> {
  try {
    if (key === 'edit') {
      editingId.value = row.id
      drawerOpen.value = true
    } else if (key === 'delist' || key === 'relist') {
      await setCatalogListed(row.id, row.row_version, key === 'relist')
      toast.success(t(key === 'relist' ? 'catalogAdmin.toast.relisted' : 'catalogAdmin.toast.delisted'))
      await list.reload()
    } else if (key === 'access-all' || key === 'access-granted') {
      await setCatalogAccess(row.id, row.row_version, key === 'access-all' ? 'all' : 'granted')
      toast.success(t('catalogAdmin.toast.access'))
      await list.reload()
    } else if (key === 'delete') {
      await deleteCatalogModel(row.id, row.row_version)
      toast.success(t('catalogAdmin.toast.deleted'))
      await list.reload()
    }
  } catch (e) {
    toast.error(errorKey(e) === 'GATEX_MODEL_CHANGED' ? t('catalogAdmin.toast.stale') : errorMessage(e))
    await list.reload()
  }
}
</script>

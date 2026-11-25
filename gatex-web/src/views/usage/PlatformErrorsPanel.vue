<template>
  <div class="flex flex-col gap-4">
    <FitFilterBar :fields="fields" data-test="errors-filter" @search="search" @reset="reset">
      <template #field-time>
        <InstantRangePicker :model-value="draft.time" @update:model-value="(v) => (draft.time = v)" />
      </template>
      <template #field-q>
        <GxInput v-model="draft.q" :placeholder="t('usageAll.filter.keyword')" :aria-label="t('usageAll.filter.keyword')" autocomplete="off" data-test="errors-q" />
      </template>
      <template #field-status>
        <GxSelect :model-value="draft.status || null" :options="statusOptions" :placeholder="t('usageAll.filter.status')" :aria-label="t('usageAll.filter.status')" :searchable="false" clearable data-test="errors-status" @update:model-value="(v) => (draft.status = v === null || v === undefined ? '' : String(v))" />
      </template>
      <template #field-phase>
        <GxSelect :model-value="draft.phase || null" :options="phaseOptions" :placeholder="t('usageAll.filter.phase')" :aria-label="t('usageAll.filter.phase')" :searchable="false" clearable data-test="errors-phase" @update:model-value="(v) => (draft.phase = v === null || v === undefined ? '' : String(v))" />
      </template>
      <template #field-owner>
        <GxSelect :model-value="draft.owner || null" :options="ownerOptions" :placeholder="t('usageAll.filter.owner')" :aria-label="t('usageAll.filter.owner')" :searchable="false" clearable data-test="errors-owner" @update:model-value="(v) => (draft.owner = v === null || v === undefined ? '' : String(v))" />
      </template>
      <template #field-group>
        <GxSelect :model-value="draft.group" :options="groupOptions" :placeholder="t('usageAll.filter.group')" :aria-label="t('usageAll.filter.group')" searchable="auto" clearable data-test="errors-group" @update:model-value="(v) => (draft.group = typeof v === 'number' ? v : null)" />
      </template>
      <template #field-view>
        <GxSelect :model-value="draft.view" :options="viewOptions" :aria-label="t('usageAll.filter.view')" :searchable="false" data-test="errors-view" @update:model-value="(v) => (draft.view = (v as OpsErrorView) || 'errors')" />
      </template>
    </FitFilterBar>

    <p v-if="people.failed.value" class="rounded border border-border bg-canvas px-3 py-2 text-body text-fg-muted" data-test="ops-who-failed">{{ t('usage.resolveFailed') }}</p>

    <div class="overflow-hidden rounded-lg border border-border bg-surface" :class="loading && items.length > 0 && 'opacity-60'" :aria-busy="loading" data-test="errors-table">
      <GxDataTable :columns="columns" :data="items" :loading="loading && items.length === 0" row-key="id" server-side-sort default-sort-key="created_at" default-sort-order="desc" @sort="onSort">
        <template #cell-created_at="{ row }"><span class="tabular-nums">{{ wallSeconds(new Date(row.created_at)).replace('T', ' ') }}</span></template>
        <template #cell-status_code="{ row }"><GxTag :tone="row.status_code >= 500 ? 'danger' : row.status_code >= 400 ? 'warning' : 'neutral'">{{ row.status_code }}</GxTag></template>
        <template #cell-who="{ row }"><PersonCell :id="row.user_id" :email="row.user_email" :people="people.people.value" /></template>
        <template #cell-model="{ row }">{{ row.model || '-' }}</template>
        <template #cell-account="{ row }">
          <p class="truncate text-fg">{{ row.account_name || '-' }}</p>
          <p v-if="row.group_name" class="truncate text-caption text-fg-muted">{{ row.group_name }}</p>
        </template>
        <template #cell-phase="{ row }">
          <p class="truncate text-fg">{{ phaseText(row.phase) }}</p>
          <p class="truncate font-mono text-caption text-fg-muted">{{ row.type }}</p>
        </template>
        <template #cell-message="{ row }"><span class="block max-w-[320px] truncate text-fg-muted" :title="row.message">{{ row.message }}</span></template>
        <template #cell-actions="{ row }">
          <GxButton size="sm" variant="link" data-test="error-detail" @click="openId = row.id">{{ t('usage.detail') }}</GxButton>
        </template>
        <template #empty><TableEmpty :error="error" :filtered="filtered" :title="t('usageAll.errors.empty')" @retry="load(page)" @reset="reset" /></template>
      </GxDataTable>
      <GxPagination v-if="total > 0" :total="total" :page="page" :page-size="pageSize" @update:page="(p) => load(p)" @update:page-size="(s) => ((pageSize = s), load(1))" />
    </div>

    <OpsErrorDetailDrawer :show="openId !== null" kind="request" :id="openId" @close="openId = null" @refused="disabled = true" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { errorKey, errorMessage } from '@/api/errors'
import { listOpsErrors, type OpsErrorView, type OpsRequestError } from '@/api/ops'
import { listAllGroups } from '@/api/team'
import { GxButton, GxDataTable, GxInput, GxPagination, GxSelect, GxTag, type Column } from '@/components/base'
import { TableEmpty } from '@/components/house'
import { useAsyncResource } from '@/composables/useAsyncResource'
import OpsErrorDetailDrawer from '@/views/platform/ops/OpsErrorDetailDrawer.vue'
import PersonCell from '@/views/platform/ops/PersonCell.vue'
import { useOpsPeople } from '@/views/platform/ops/people'
import FitFilterBar from './FitFilterBar.vue'
import type { FitField } from './fitFilter'
import InstantRangePicker from './InstantRangePicker.vue'
import { effectiveInstants, wallSeconds, type InstantRange } from './usageFilters'

/**
 * 错误请求 of the whole platform: the failed requests of the ops error log (GET /admin/ops/request-errors, the list
 * the ops page reads), with the call list's filter bar and window (the last 24 hours by default). The person behind
 * each upstream user is resolved per page; a row opens the ops error detail.
 */
const { t } = useI18n()
const people = useOpsPeople()

const USUAL_CODES = [400, 401, 403, 404, 409, 413, 422, 429, 500, 502, 503, 504, 529]
const PHASES = ['request', 'auth', 'account_auth', 'routing', 'upstream', 'network', 'internal']
const OWNERS = ['provider', 'client', 'platform']

interface ErrorFilters {
  time: InstantRange
  q: string
  status: string
  phase: string
  owner: string
  group: number | null
  view: OpsErrorView
}
const defaults = (): ErrorFilters => ({ time: { from: '', to: '' }, q: '', status: '', phase: '', owner: '', group: null, view: 'errors' })
const draft = reactive<ErrorFilters>(defaults())
const applied = ref<ErrorFilters>(defaults())

const fields = computed<FitField[]>(() => [
  { key: 'time', span: 2, active: !!(draft.time.from || draft.time.to) },
  { key: 'q', active: draft.q.trim() !== '' },
  { key: 'status', active: draft.status !== '' },
  { key: 'phase', active: draft.phase !== '' },
  { key: 'owner', active: draft.owner !== '' },
  { key: 'group', active: draft.group !== null },
  { key: 'view', active: draft.view !== 'errors' }
])
const filtered = computed(() => JSON.stringify(applied.value) !== JSON.stringify(defaults()))

const groups = useAsyncResource((signal) => listAllGroups(signal))
const groupOptions = computed(() => (groups.data.value ?? []).map((g) => ({ value: g.id, label: g.name })))
const statusOptions = computed(() => USUAL_CODES.map((c) => ({ value: String(c), label: String(c) })))
const phaseOptions = computed(() => PHASES.map((p) => ({ value: p, label: t(`ops.errors.phases.${p}`) })))
const ownerOptions = computed(() => OWNERS.map((o) => ({ value: o, label: t(`ops.errors.owners.${o}`) })))
const viewOptions = computed(() => [
  { value: 'errors', label: t('ops.errors.viewErrors') },
  { value: 'excluded', label: t('ops.errors.viewExcluded') },
  { value: 'all', label: t('ops.errors.viewAll') }
])
const phaseText = (p: string): string => (PHASES.includes(p) ? t(`ops.errors.phases.${p}`) : p || '-')

const columns = computed<Column[]>(() => [
  { key: 'created_at', label: t('usageAll.col.time'), sortable: true },
  { key: 'who', label: t('usageAll.col.user') },
  { key: 'model', label: t('usageAll.col.model'), sortable: true },
  { key: 'status_code', label: t('usageAll.filter.status'), sortable: true },
  { key: 'account', label: t('usageAll.col.account') },
  { key: 'phase', label: t('usageAll.filter.phase') },
  { key: 'message', label: t('usage.col.message') },
  { key: 'actions', label: t('usageAll.col.actions'), class: 'w-[72px] min-w-[72px] text-right' }
])

const sort = ref<{ by: string; order: 'asc' | 'desc' }>({ by: 'created_at', order: 'desc' })
const page = ref(1)
const pageSize = ref(20)
const items = ref<OpsRequestError[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')
const disabled = ref(false)
const openId = ref<number | null>(null)

let controller: AbortController | null = null
async function load(next = page.value): Promise<void> {
  page.value = next
  controller?.abort()
  const mine = (controller = new AbortController())
  loading.value = true
  error.value = ''
  const f = applied.value
  const w = effectiveInstants(f.time)
  try {
    const res = await listOpsErrors(
      'request',
      {
        start_time: w.from.toISOString(),
        end_time: w.to.toISOString(),
        group_id: f.group ?? undefined,
        q: f.q.trim() || undefined,
        status_codes: f.status || undefined,
        phase: f.phase || undefined,
        error_owner: f.owner || undefined,
        view: f.view,
        sort_by: sort.value.by,
        sort_order: sort.value.order,
        page: page.value,
        page_size: pageSize.value
      },
      mine.signal
    )
    if (mine.signal.aborted) return
    items.value = res.items
    total.value = Number(res.total) || 0
    disabled.value = false
    void people.resolve(res.items.map((r) => r.user_id), mine.signal)
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    disabled.value = errorKey(e) === 'OPS_DISABLED'
    items.value = []
    total.value = 0
    error.value = disabled.value ? t('usageAll.errors.disabled') : errorMessage(e)
  }
  if (!mine.signal.aborted) loading.value = false
}

function search(): void {
  applied.value = JSON.parse(JSON.stringify(draft)) as ErrorFilters
  void load(1)
}
function reset(): void {
  Object.assign(draft, defaults())
  sort.value = { by: 'created_at', order: 'desc' }
  search()
}
function onSort(by: string, order: 'asc' | 'desc'): void {
  sort.value = { by, order }
  void load(1)
}

void load(1)
onBeforeUnmount(() => controller?.abort())
</script>

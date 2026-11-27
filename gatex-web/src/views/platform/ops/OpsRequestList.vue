<template>
  <GxDrawer :show="show" :title="t('ops.requests.title')" size="lg" @close="emit('close')">
    <div class="space-y-3 p-4" data-test="ops-requests-drawer">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <Segmented :model-value="preset" :options="presetOptions" :label="t('ops.requests.title')" data-test="ops-requests-preset" @update:model-value="(p) => ((preset = p), reload(1))" />
        <GxButton size="sm" :loading="loading" data-test="ops-requests-refresh" @click="reload(page)">{{ t('ops.refresh') }}</GxButton>
      </div>
      <p v-if="people.failed.value" class="gx-alert gx-alert-warning" data-test="ops-who-failed">{{ t('usage.resolveFailed') }}</p>

      <GxDataTable :columns="columns" :data="items" :sticky-actions-column="false" :sticky-first-column="false" :loading="loading && items.length === 0" :row-key="(r: OpsRequestRow) => `${r.request_id}-${r.created_at}`">
        <!-- The request id sits under the time, so that every column fits the drawer without a sideways scroll. -->
        <template #cell-created_at="{ row }">
          <p class="tabular-nums">{{ formatDateTime(row.created_at) }}</p>
          <span class="flex items-center gap-1"><code class="max-w-[150px] truncate font-mono text-caption text-fg-muted" :title="displayRequestId(row.request_id)" data-test="ops-request-id">{{ displayRequestId(row.request_id) }}</code><CopyButton :value="displayRequestId(row.request_id)" /></span>
        </template>
        <template #cell-kind="{ row }">
          <GxTag :tone="row.kind === 'error' ? 'danger' : 'success'">{{ t(`ops.requests.kind.${row.kind}`) }}</GxTag>
          <p v-if="row.status_code" class="mt-1"><GxTag :tone="row.status_code >= 500 ? 'danger' : row.status_code >= 400 ? 'warning' : 'neutral'">{{ row.status_code }}</GxTag></p>
        </template>
        <template #cell-model="{ row }">
          <p class="truncate text-fg">{{ row.model || '-' }}</p>
          <p class="truncate text-caption text-fg-muted">{{ row.platform ? platformLabel(row.platform) : '' }}</p>
        </template>
        <template #cell-user="{ row }"><PersonCell :id="row.user_id" :email="undefined" :people="people.people.value" /></template>
        <template #cell-account="{ row }"><span class="tabular-nums text-fg-muted">{{ row.account_id ? `#${row.account_id}` : '-' }}</span></template>
        <template #cell-duration_ms="{ row }">
          <p class="tabular-nums" data-test="ops-request-duration">{{ ms(row.duration_ms) }}</p>
          <p class="text-caption tabular-nums text-fg-muted"><span class="mr-1">{{ t('ops.card.ttft') }}</span><span data-test="ops-request-ttft">{{ ms(row.first_token_ms) }}</span></p>
        </template>
        <template #cell-actions="{ row }">
          <!-- AIStack DataTableActions: actions with an icon are icon-only text buttons, their label the tooltip -->
          <div class="flex items-center justify-end gap-1">
            <GxButton v-if="row.error_id" variant="text" size="sm" :aria-label="t('ops.requests.viewError')" :title="t('ops.requests.viewError')" data-test="ops-request-error" @click="emit('openError', row.error_id!)">
              <template #icon><GxIcon name="warning" /></template>
            </GxButton>
            <RouterLink
              v-if="row.request_id"
              :to="usageLinkOf(row.request_id, row.created_at)"
              class="gx-btn gx-btn-text gx-btn-sm gx-btn-icon-only"
              :aria-label="t('ops.detail.toUsage')"
              :title="t('ops.detail.toUsage')"
              data-test="ops-request-usage"
              @click="emit('close')"
            >
              <GxIcon name="export" />
            </RouterLink>
          </div>
        </template>
        <template #empty><TableEmpty :error="error" :title="t('ops.requests.empty')" @retry="reload(page)" /></template>
      </GxDataTable>
      <GxPagination v-if="total > 0" :total="total" :page="page" :page-size="pageSize" @update:page="(p) => reload(p)" @update:page-size="(s) => ((pageSize = Math.min(100, s)), reload(1))" />
    </div>
  </GxDrawer>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { GxIcon } from '@/components/icons'
import { errorKey, errorMessage } from '@/api/errors'
import { platformLabel } from '@/api/limits'
import { listOpsRequests, type OpsRequestRow } from '@/api/ops'
import { GxButton, GxDataTable, GxDrawer, GxPagination, GxTag, type Column } from '@/components/base'
import { CopyButton, formatDateTime, Segmented, TableEmpty } from '@/components/house'
import { num } from './loaded'
import { queryOf, type OpsFilters } from './opsFilters'
import PersonCell from './PersonCell.vue'
import { useOpsPeople } from './people'
import { REQUEST_PRESETS, type RequestPreset } from './requestPresets'
import { displayRequestId, usageLinkOf } from './usageLink'

/**
 * 请求明细: the requests of the window (successes and failures, one row each), for the platform and group of
 * the page; at most 100 a page. A failure leads to its error detail; every request leads to the call list.
 * Accounts are named `#id` (the rows carry only the id).
 */
const props = defineProps<{ show: boolean; open: RequestPreset; filters: OpsFilters }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'openError', id: number): void; (e: 'refused'): void }>()
const { t } = useI18n()
const people = useOpsPeople()

const preset = ref<RequestPreset>('all')
const page = ref(1)
const pageSize = ref(20)
const items = ref<OpsRequestRow[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')

const presetOptions = computed(() => (Object.keys(REQUEST_PRESETS) as RequestPreset[]).map((k) => ({ value: k, label: t(`ops.requests.preset.${k}`) })))
const columns = computed<Column[]>(() => [
  { key: 'created_at', label: t('usage.col.time') },
  { key: 'kind', label: t('ops.requests.type') },
  { key: 'model', label: t('usage.col.model') },
  { key: 'user', label: t('usage.col.user') },
  { key: 'account', label: t('usage.col.account') },
  { key: 'duration_ms', label: t('ops.requests.duration') },
  { key: 'actions', label: t('usage.col.actions'), class: 'text-right' }
])
const ms = (v: number | null | undefined): string => (typeof v === 'number' ? `${v} ms` : '-')

let controller: AbortController | null = null
async function reload(next = page.value): Promise<void> {
  if (!props.show) return
  page.value = next
  controller?.abort()
  const mine = (controller = new AbortController())
  loading.value = true
  error.value = ''
  try {
    const res = await listOpsRequests({ ...queryOf(props.filters), ...REQUEST_PRESETS[preset.value], page: page.value, page_size: Math.min(100, pageSize.value) }, mine.signal)
    if (mine.signal.aborted) return
    items.value = res.items
    total.value = num(res.total)
    void people.resolve(res.items.map((r) => r.user_id), mine.signal)
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    // The page's own switch is off after all: the page goes to its off state.
    if (errorKey(e) === 'OPS_DISABLED') emit('refused')
    items.value = []
    total.value = 0
    error.value = errorMessage(e)
  }
  if (!mine.signal.aborted) loading.value = false
}

// Opening starts from the preset it was opened with; the window, the platform and the group change the list under it.
watch(
  () => [props.show, props.open] as const,
  ([open]) => {
    if (!open) return
    preset.value = props.open
    items.value = []
    void reload(1)
  }
)
watch(
  () => props.filters,
  () => void reload(1),
  { deep: true }
)
onBeforeUnmount(() => controller?.abort())
</script>

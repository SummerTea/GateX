<template>
  <div class="flex flex-col gap-4">
    <UsageFilterBar mode="calls" :filters="list.filters" :key-options="keyOptions" @search="list.search" @reset="list.reset()" @apply="(p) => list.apply(p)" @draft="(p) => Object.assign(list.filters, p)" />

    <section v-if="source.stats" class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="usage-stats">
      <template v-if="stats">
        <GxStatCard :title="t('usage.stat.requests')" :value="formatNumber(stats.total_requests)" :icon="icon('chartBar')" />
        <GxStatCard :title="t('usage.stat.tokens')" :value="formatNumber(stats.total_tokens)" :icon="icon('grid')" icon-variant="success" />
        <GxStatCard :title="t('usage.stat.cost')" :value="totalCost(stats.total_actual_cost)" :icon="icon('inbox')" icon-variant="warning" />
        <GxStatCard :title="t('usage.stat.duration')" :value="durationLabel(stats.average_duration_ms)" :icon="icon('clock')" />
      </template>
      <template v-else-if="statsError">
        <div class="col-span-full flex items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 text-body" data-test="usage-stats-error">
          <span class="text-fg-muted">{{ statsError }}</span>
          <GxButton size="sm" @click="loadStats">{{ t('house.list.retry') }}</GxButton>
        </div>
      </template>
      <template v-else>
        <div v-for="i in 4" :key="i" class="flex h-[74px] items-center gap-3 rounded-lg border border-border bg-surface p-4 shadow-card"><GxSkeleton height="20px" width="60%" /></div>
      </template>
    </section>

    <div class="overflow-hidden rounded-lg border border-border bg-surface" :class="refreshing && 'opacity-60'" :aria-busy="list.loading.value" data-test="usage-table">
      <div class="flex flex-wrap items-center justify-end gap-3 border-b border-border px-4 py-2">
        <span v-if="exporting" class="text-body text-fg-muted tabular-nums" role="status" data-test="export-progress">{{ progressText }}</span>
        <GxButton v-if="exporting" size="sm" data-test="export-cancel" @click="cancelExport">{{ t('usage.export.cancel') }}</GxButton>
        <GxButton v-else size="sm" :disabled="list.loading.value || list.items.value.length === 0" :title="list.items.value.length === 0 ? t('usage.export.empty') : undefined" data-test="export" @click="runExport">
          <template #icon><GxIcon name="download" /></template>
          {{ t('usage.export.button') }}
        </GxButton>
      </div>
      <p v-if="exportNote" class="border-b border-border bg-canvas px-4 py-2 text-body text-fg-muted" data-test="export-note">{{ exportNote }}</p>
      <div v-if="partial" class="flex flex-wrap items-center justify-between gap-3 border-b border-warning-500 bg-warning-50 px-4 py-2 text-body" data-test="export-partial">
        <span>{{ t('usage.export.partial', { n: formatNumber(partial.rows.length) }) }}</span>
        <GxButton size="sm" data-test="export-partial-download" @click="downloadPartial">{{ t('usage.export.partialDownload') }}</GxButton>
      </div>
      <UsageRecordsTable :rows="list.items.value" :loading="initialLoading" @detail="openDetail">
        <template #empty><TableEmpty :error="list.error.value" :filtered="list.filtered.value" :title="t('usage.empty')" @retry="list.reload" @reset="list.reset()" /></template>
      </UsageRecordsTable>
      <GxPagination
        v-if="source.paging === 'page' && list.total.value > 0"
        :total="list.total.value"
        :page="list.page.value"
        :page-size="list.pageSize.value"
        @update:page="list.setPage"
        @update:page-size="list.setPageSize"
      />
      <div v-else-if="source.paging === 'cursor' && (list.hasPrev.value || list.hasNext.value)" class="flex items-center justify-between border-t border-border px-4 py-3" data-test="cursor-pager">
        <!-- A cursor is only known once its page has arrived: no move while a page is loading. -->
        <GxButton size="sm" :disabled="!list.hasPrev.value || list.loading.value" data-test="pager-prev" @click="list.prevPage">{{ t('usage.prev') }}</GxButton>
        <span class="text-body text-fg-muted">{{ t('usage.pageOf', { page: list.page.value }) }}</span>
        <GxButton size="sm" :disabled="!list.hasNext.value || list.loading.value" data-test="pager-next" @click="list.nextPage">{{ t('usage.next') }}</GxButton>
      </div>
    </div>

    <UsageDetailDrawer :show="drawer.open" :record="drawer.row" :load="source.detail" :show-upstream-endpoint="source.showUpstreamEndpoint" @close="drawer.open = false">
      <template #extra="slotProps"><slot name="detail-extra" v-bind="slotProps" /></template>
    </UsageDetailDrawer>
  </div>
</template>

<script setup lang="ts">
import { computed, h, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import type { UsageRecord, UsageStats } from '@/api/usageRecords'
import { GxButton, GxPagination, GxSkeleton, GxStatCard, useToast } from '@/components/base'
import { formatNumber, TableEmpty } from '@/components/house'
import { GxIcon, type GxIconName } from '@/components/icons'
import { useListPage } from '@/composables/useListPage'
import UsageDetailDrawer from './UsageDetailDrawer.vue'
import UsageFilterBar from './UsageFilterBar.vue'
import UsageRecordsTable from './UsageRecordsTable.vue'
import { collectUsageRows, downloadText, EXPORT_ROW_CAP, usageCsv } from './usageExport'
import { effectiveRange, usageFields } from './usageFilters'
import { durationLabel, totalCost } from './usageLabels'
import type { UsageSource } from './usageSource'

const props = withDefaults(
  defineProps<{
    source: UsageSource
    keyOptions: Array<{ value: number; label: string }>
    /** Rows an export may collect at most (EXPORT_ROW_CAP); a smaller value is for tests. */
    exportCap?: number
  }>(),
  { exportCap: EXPORT_ROW_CAP }
)
const { t } = useI18n()
const toast = useToast()

const list = useListPage({
  fields: usageFields,
  paging: props.source.paging,
  sort: { allowed: ['created_at'], default: { by: 'created_at', order: 'desc' } },
  fetch: ({ page, pageSize, cursor, sort, filters, signal }) => props.source.list({ page, pageSize, cursor, sort: { by: sort.by, order: sort.order }, filters, signal })
})
const initialLoading = computed(() => list.loading.value && list.items.value.length === 0)
const refreshing = computed(() => list.loading.value && list.items.value.length > 0)

/*
 * ---- stats of the filtered range: refetched whenever the applied filters change ----
 * The cost here is a total and shows 4 decimals (totalCost); the rows and the detail show single calls
 * with 6 (rowCost). See usageLabels.ts.
 */
const stats = ref<UsageStats | null>(null)
const statsError = ref('')
let statsController: AbortController | null = null

async function loadStats(): Promise<void> {
  if (!props.source.stats) return
  statsController?.abort()
  const mine = (statsController = new AbortController())
  statsError.value = ''
  stats.value = null
  try {
    const res = await props.source.stats(list.applied.value, mine.signal)
    if (!mine.signal.aborted) stats.value = res
  } catch (e) {
    if (!mine.signal.aborted) statsError.value = errorMessage(e)
  }
}
watch(() => JSON.stringify(list.applied.value), loadStats, { immediate: true })
onBeforeUnmount(() => {
  statsController?.abort()
  exportController?.abort()
})

/* ---- detail ---- */
const drawer = reactive<{ open: boolean; row: UsageRecord | null }>({ open: false, row: null })
function openDetail(row: UsageRecord): void {
  drawer.row = row
  drawer.open = true
}

/* ---- CSV export of the filtered set ---- */
const exporting = ref(false)
const progress = reactive<{ done: number; total: number | null }>({ done: 0, total: null })
const exportNote = ref('')
/** Seconds of the rate-limit wait in progress (0 = not waiting). */
const waiting = ref(0)
/** What a rate-limited export had read when it gave up: offered as a file that says it is incomplete. */
const partial = shallowRef<{ rows: UsageRecord[]; from: string; to: string } | null>(null)
// It belongs to the filters it ran under.
watch(
  () => JSON.stringify(list.applied.value),
  () => (partial.value = null)
)
let exportController: AbortController | null = null
const progressText = computed(() => {
  if (waiting.value > 0) return t('usage.export.waiting', { seconds: waiting.value, done: progress.done })
  return progress.total === null ? t('usage.export.progressUnknown', { done: progress.done }) : t('usage.export.progress', { done: progress.done, total: progress.total })
})

async function runExport(): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  exportNote.value = ''
  partial.value = null
  waiting.value = 0
  progress.done = 0
  progress.total = null
  const mine = (exportController = new AbortController())
  const filters = JSON.parse(JSON.stringify(list.applied.value)) as typeof list.filters
  try {
    const result = await collectUsageRows(props.source, filters, {
      cap: props.exportCap,
      signal: mine.signal,
      onProgress: (done, total) => {
        waiting.value = 0
        progress.done = done
        progress.total = total
      },
      onWait: (seconds) => (waiting.value = seconds)
    })
    const { rows, capped } = result
    if (rows.length === 0) {
      toast.info(t('usage.export.empty'))
      return
    }
    const range = effectiveRange(filters.range)
    if (result.partial) {
      partial.value = { rows, from: range.from, to: range.to }
      return
    }
    downloadText(t('usage.export.file', { from: range.from, to: range.to }), usageCsv(rows))
    toast.success(t('usage.export.done', { n: formatNumber(rows.length) }))
    if (capped) exportNote.value = t('usage.export.capped', { cap: formatNumber(props.exportCap) })
  } catch (e) {
    if ((e as { name?: string })?.name === 'AbortError' || mine.signal.aborted) toast.info(t('usage.export.cancelled'))
    else toast.error(t('usage.export.failed', { message: errorMessage(e) }))
  } finally {
    exporting.value = false
    waiting.value = 0
  }
}

function downloadPartial(): void {
  const p = partial.value
  if (!p) return
  downloadText(t('usage.export.partialFile', { from: p.from, to: p.to }), usageCsv(p.rows))
}

function cancelExport(): void {
  exportController?.abort()
}

const icon = (name: GxIconName) => (_p: unknown, { attrs }: { attrs: Record<string, unknown> }) => h(GxIcon, { name, ...attrs })
</script>

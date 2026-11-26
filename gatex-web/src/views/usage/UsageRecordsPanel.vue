<template>
  <div class="flex flex-col gap-4">
    <!-- The filter bar of the list: it edits `list.filters` and calls search / apply / reset. -->
    <slot name="filters" :list="list" />

    <section v-if="source.stats" class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="usage-stats">
      <template v-if="stats">
        <GxStatCard :title="t('usage.stat.requests')" :value="formatNumber(stats.requests)" :icon="icon('chartBar')" />
        <GxStatCard :title="t('usage.stat.tokens')" :value="formatNumber(stats.tokens)" :icon="icon('grid')" icon-variant="success" />
        <GxStatCard :title="t('usage.stat.cost')" :value="totalCost(stats.cost)" :icon="icon('inbox')" icon-variant="warning" />
        <GxStatCard v-if="stats.durationMs !== undefined" :title="t('usage.stat.duration')" :value="durationLabel(stats.durationMs)" :icon="icon('clock')" />
        <GxStatCard v-else-if="stats.members !== undefined" :title="t('usage.stat.members')" :value="formatNumber(stats.members)" :icon="icon('users')" />
      </template>
      <template v-else-if="statsState === 'na'">
        <p class="col-span-full rounded-lg border border-border bg-surface px-4 py-3 text-body text-fg-muted" data-test="usage-stats-na">{{ t('usage.stat.notApplicable') }}</p>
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
        <!-- What the list adds to its toolbar (the column settings of the platform list). -->
        <slot name="toolbar" />
        <span v-if="exporting" class="text-body text-fg-muted tabular-nums" role="status" data-test="export-progress">{{ progressText }}</span>
        <GxButton v-if="exporting" size="sm" data-test="export-cancel" @click="cancelExport">{{ t('usage.export.cancel') }}</GxButton>
        <GxButton v-else size="sm" :disabled="list.loading.value || list.items.value.length === 0" :title="list.items.value.length === 0 ? t('usage.export.empty') : undefined" data-test="export" @click="runExport">
          <template #icon><GxIcon name="download" /></template>
          {{ t('usage.export.button') }}
        </GxButton>
      </div>
      <p v-if="exportNote" class="border-b border-border bg-canvas px-4 py-2 text-body text-fg-muted" data-test="export-note">{{ exportNote }}</p>
      <div v-if="partial" class="flex flex-wrap items-center justify-between gap-3 border-b border-warning-500 bg-warning-50 px-4 py-2 text-body" data-test="export-partial">
        <span>{{ partial.rateLimited ? t('usage.export.partial', { n: formatNumber(partial.rows.length) }) : t('usage.export.partialError', { message: partial.message, n: formatNumber(partial.rows.length) }) }}</span>
        <GxButton size="sm" data-test="export-partial-download" @click="downloadPartial">{{ t('usage.export.partialDownload') }}</GxButton>
      </div>
      <!-- The platform list could not read who its upstream users are: said, so the addresses are not taken for the whole truth. -->
      <p v-if="list.items.value.some((r) => r.whoFailed)" class="border-b border-border bg-canvas px-4 py-2 text-body text-fg-muted" data-test="usage-who-failed">{{ t('usage.resolveFailed') }}</p>
      <!-- A list may bring its own table (slot `table`); the empty state stays the panel's. -->
      <slot name="table" :list="list" :loading="initialLoading" :open-detail="openDetail" :empty="emptyState">
        <UsageRecordsTable :rows="list.items.value" :loading="initialLoading" :columns="source.columns" @detail="openDetail">
          <template #empty><component :is="emptyState" /></template>
        </UsageRecordsTable>
      </slot>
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

    <UsageDetailDrawer
      :show="drawer.open"
      :record="drawer.row"
      :load="source.detail"
      :show-upstream="source.showUpstream"
      :body-allowed="bodyAllowed()"
      @close="drawer.open = false"
    />
  </div>
</template>

<script setup lang="ts" generic="F extends FieldMap">
import { computed, h, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import type { UsageRecord } from '@/api/usageRecords'
import { GxButton, GxPagination, GxSkeleton, GxStatCard, useToast } from '@/components/base'
import { formatNumber, TableEmpty } from '@/components/house'
import { GxIcon, type GxIconName } from '@/components/icons'
import type { FieldMap, FilterValues } from '@/composables/listFields'
import { useListPage } from '@/composables/useListPage'
import { useSessionStore } from '@/stores/session'
import UsageDetailDrawer from './UsageDetailDrawer.vue'
import UsageRecordsTable from './UsageRecordsTable.vue'
import { collectUsageRows, downloadText, EXPORT_ROW_CAP, usageCsv } from './usageExport'
import { durationLabel, totalCost } from './usageLabels'
import type { UsageSource, UsageSummary } from './usageSource'

/**
 * A call list: stats strip, table, paging, CSV export and the detail drawer over a UsageSource. The list's
 * own filters (`fields`, also its URL keys) and filter bar (slot `filters`) come from the page.
 */
const props = withDefaults(
  defineProps<{
    source: UsageSource<FilterValues<F>>
    fields: F
    /** Filters 重置 leaves alone (the team picker of the team list). */
    resetKeep?: Array<keyof F & string>
    /** Rows an export may collect at most (EXPORT_ROW_CAP); a smaller value is for tests. */
    exportCap?: number
  }>(),
  { exportCap: EXPORT_ROW_CAP, resetKeep: () => [] }
)
const { t } = useI18n()
const toast = useToast()
const session = useSessionStore()

const list = useListPage({
  fields: props.fields,
  paging: props.source.paging,
  sort: { allowed: ['created_at'], default: { by: 'created_at', order: 'desc' } },
  fetch: ({ page, pageSize, cursor, sort, filters, signal, fresh }) =>
    props.source.list({ page, pageSize, cursor, sort: { by: sort.by, order: sort.order }, filters, signal, fresh })
})
const initialLoading = computed(() => list.loading.value && list.items.value.length === 0)
const refreshing = computed(() => list.loading.value && list.items.value.length > 0)

/*
 * ---- stats of the filtered range: refetched whenever the applied filters change ----
 * The cost here is a total and shows 4 decimals (totalCost); the rows and the detail show single calls
 * with 6 (rowCost). See usageLabels.ts. A source answers `null` when its summary cannot apply the filters
 * in use: the strip then says so instead of showing the numbers of a wider set.
 */
const stats = ref<UsageSummary | null>(null)
const statsState = ref<'loading' | 'ok' | 'na' | 'error'>('loading')
const statsError = ref('')
let statsController: AbortController | null = null

async function loadStats(): Promise<void> {
  if (!props.source.stats) return
  statsController?.abort()
  const mine = (statsController = new AbortController())
  statsError.value = ''
  stats.value = null
  statsState.value = 'loading'
  try {
    const res = await props.source.stats(list.applied.value, mine.signal)
    if (mine.signal.aborted) return
    stats.value = res
    statsState.value = res ? 'ok' : 'na'
  } catch (e) {
    if (mine.signal.aborted) return
    statsError.value = errorMessage(e)
    statsState.value = 'error'
  }
}
watch(() => JSON.stringify(list.applied.value), loadStats, { immediate: true })
onBeforeUnmount(() => {
  statsController?.abort()
  exportController?.abort()
})

/** The table's empty state: an error with retry, "no match" with reset, or plain empty. */
const emptyState = () =>
  h(TableEmpty, { error: list.error.value, filtered: list.filtered.value, title: t('usage.empty'), onRetry: list.reload, onReset: () => list.reset(props.resetKeep) })

/* ---- detail ---- */
const drawer = reactive<{ open: boolean; row: UsageRecord | null }>({ open: false, row: null })
function openDetail(row: UsageRecord): void {
  drawer.row = row
  drawer.open = true
}

/**
 * Whether the 请求 / 响应 tabs are offered (`request_log` of the team context). The request log must be
 * on. In the own list every row is the viewer's, which the server always lets them read. In the team and
 * platform lists the tabs are there for someone who may read other members' bodies (`can_read_team`), on
 * every row; who may read which one is the server's decision per read, and its typed answer is shown.
 * (No guess from a row's member or user id: the own rows of upstream carry a `user` object too.)
 */
function bodyAllowed(): boolean {
  const caps = session.member?.request_log
  return caps?.enabled === true && (props.source.ownRecords === true || caps.can_read_team === true)
}

/* ---- CSV export of the filtered set ---- */
const exporting = ref(false)
const progress = reactive<{ done: number; total: number | null }>({ done: 0, total: null })
const exportNote = ref('')
/** Seconds of the rate-limit wait in progress (0 = not waiting). */
const waiting = ref(0)
/** What an export had read when it gave up (rate limit, or a failed page): offered as a file that says it is incomplete. */
const partial = shallowRef<{ rows: UsageRecord[]; from: string; to: string; rateLimited: boolean; message: string } | null>(null)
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
  const filters = JSON.parse(JSON.stringify(list.applied.value)) as FilterValues<F>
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
    const range = props.source.range(filters)
    if (result.partial) {
      const rateLimited = (result.error as { status?: number } | null | undefined)?.status === 429
      partial.value = { rows, from: range.from, to: range.to, rateLimited, message: errorMessage(result.error) }
      return
    }
    downloadText(t('usage.export.file', { from: range.from, to: range.to }), usageCsv(rows, props.source.columns))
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
  downloadText(t('usage.export.partialFile', { from: p.from, to: p.to }), usageCsv(p.rows, props.source.columns))
}

function cancelExport(): void {
  exportController?.abort()
}

const icon = (name: GxIconName) => (_p: unknown, { attrs }: { attrs: Record<string, unknown> }) => h(GxIcon, { name, ...attrs })
</script>

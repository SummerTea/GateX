<template>
  <GxDataTable
    :columns="columns"
    :data="rows"
    :loading="loading"
    row-key="id"
    server-side-sort
    dense
    :column-settings="false"
    default-sort-key="time"
    :default-sort-order="order"
    data-test="platform-records"
    @sort="(_k: string, o: 'asc' | 'desc') => emit('sort', o)"
  >
    <template v-for="c in columns" :key="`h-${c.key}`" #[`header-${c.key}`]>
      <div class="relative flex items-center" :class="alignOf(c.key) === 'right' && 'justify-end'" :style="widthStyle(c.key)">
        <span class="truncate">{{ c.label }}</span>
        <span
          v-if="c.key !== 'actions'"
          role="separator"
          aria-orientation="vertical"
          :aria-label="t('usageAll.columns.resize', { name: c.label })"
          :aria-valuenow="api.widthOf(c.key)"
          :aria-valuemin="COLUMN_MIN_WIDTH"
          :aria-valuemax="COLUMN_MAX_WIDTH"
          tabindex="0"
          class="absolute -right-3 top-1/2 h-5 w-2 -translate-y-1/2 cursor-col-resize rounded-sm after:absolute after:inset-y-0 after:left-1/2 after:w-px after:bg-border hover:after:bg-brand-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
          :data-test="`resize-${c.key}`"
          @click.stop
          @pointerdown.stop.prevent="(e) => startResize(e, c.key)"
          @keydown.left.prevent.stop="api.setWidth(c.key, api.widthOf(c.key) - 16)"
          @keydown.right.prevent.stop="api.setWidth(c.key, api.widthOf(c.key) + 16)"
        ></span>
      </div>
    </template>

    <template v-for="c in columns" :key="`c-${c.key}`" #[`cell-${c.key}`]="{ row }">
      <div class="min-w-0 truncate" :class="alignOf(c.key) === 'right' && 'text-right'" :style="widthStyle(c.key)" :data-col="c.key">
        <span v-if="c.key === 'time'" class="tabular-nums">{{ toSecond(row.created_at) }}</span>

        <template v-else-if="c.key === 'user'">
          <template v-if="row.who">
            <p class="truncate text-fg" :title="row.who.email">{{ row.who.name }}</p>
            <p v-if="showEmailUnder(row.who.name, row.who.email)" class="truncate text-caption text-fg-muted">{{ row.who.email }}</p>
          </template>
          <!-- An upstream user no member stands behind: the address alone (the team column is empty), 非成员 on hover. -->
          <p v-else-if="row.user" class="truncate text-fg" :title="`${row.user.email}（${t('usageAll.nonMember')}）`" data-test="non-member">{{ row.user.email }}</p>
          <span v-else>-</span>
        </template>

        <template v-else-if="c.key === 'team'">
          <span v-if="row.who" class="flex min-w-0 items-center gap-1.5">
            <span class="truncate">{{ row.who.team_name }}</span>
            <GxTag v-if="row.who.member_status !== 'active' && te(`team.memberStatus.${row.who.member_status}`)" :tone="row.who.member_status === 'removed' ? 'danger' : 'warning'">{{ t(`team.memberStatus.${row.who.member_status}`) }}</GxTag>
          </span>
          <span v-else class="text-fg-muted">-</span>
        </template>

        <!-- With 上游模型 hidden, the model cell carries the mismatch marker (the stored flag, as the filter reads it). -->
        <span v-else-if="c.key === 'model'" class="flex min-w-0 items-center gap-1">
          <span class="truncate font-medium text-fg" :title="row.model">{{ row.model }}</span>
          <span
            v-if="!upstreamShown && row.upstream_model_mismatch === true"
            class="inline-flex shrink-0 text-warning-700"
            role="img"
            :aria-label="t('usageAll.mismatch', { model: row.upstream_response_model || '-' })"
            :title="t('usageAll.mismatch', { model: row.upstream_response_model || '-' })"
            data-test="model-mismatch"
          ><GxIcon name="exclamationTriangle" size="14px" /></span>
        </span>

        <template v-else-if="c.key === 'upstream'">
          <span v-if="!row.upstream_model" class="text-fg-muted">-</span>
          <!-- Marked by the stored flag the 模型映射 filter reads, so a marked row is one the filter finds. -->
          <span v-else-if="row.upstream_model_mismatch === true" class="text-warning-700" :title="t('usageAll.mismatch', { model: row.upstream_response_model || '-' })" data-test="upstream-mismatch">{{ row.upstream_model }}</span>
          <span v-else class="text-fg-muted" :title="row.upstream_model">{{ row.upstream_model }}</span>
        </template>

        <span v-else-if="c.key === 'key'" :title="keyLabel(row)">{{ keyLabel(row) }}</span>
        <span v-else-if="c.key === 'account'" :title="row.account?.name">{{ row.account?.name ?? '-' }}</span>
        <span v-else-if="c.key === 'group'" :title="row.group?.name">{{ row.group?.name ?? '-' }}</span>
        <span v-else-if="c.key === 'kind'">{{ kindLabel(row) }}</span>
        <span v-else-if="c.key === 'billing'">{{ billingLabel(row) }}</span>

        <span v-else-if="c.key === 'tokens'" class="inline-flex items-center justify-end gap-2 font-mono text-caption tabular-nums" data-test="tokens-cell">
          <span><span class="text-fg-muted">↑</span>{{ formatNumber(row.input_tokens) }}</span>
          <span><span class="text-fg-muted">↓</span>{{ formatNumber(row.output_tokens) }}</span>
          <GxTooltip width-class="w-52">
            <template #trigger>
              <span tabindex="0" class="inline-flex text-icon outline-none hover:text-brand-500 focus-visible:text-brand-500" :aria-label="tokenSummary(row)" data-test="tokens-info"><GxIcon name="infoCircle" size="14px" /></span>
            </template>
            <dl class="space-y-0.5 font-mono" data-test="tokens-breakdown">
              <div v-for="[k, v] in tokenRows(row)" :key="k" class="flex justify-between gap-4"><dt class="text-ink-300">{{ t(`usageAll.tokens.${k}`) }}</dt><dd>{{ formatNumber(v) }}</dd></div>
            </dl>
          </GxTooltip>
        </span>

        <span v-else-if="c.key === 'cost'" class="inline-flex items-center justify-end">
          <GxTooltip width-class="w-56">
            <template #trigger>
              <span tabindex="0" class="cursor-help tabular-nums underline decoration-dotted decoration-border-strong underline-offset-4 outline-none focus-visible:text-brand-500" data-test="cost-cell">{{ rowCost(row.actual_cost) }}</span>
            </template>
            <dl class="space-y-0.5 font-mono" data-test="cost-breakdown">
              <div v-for="[k, v] in costRows(row)" :key="k" class="flex justify-between gap-4" :class="k === 'standard' && 'mt-1 border-t border-white/10 pt-1'">
                <dt class="text-ink-300">{{ t(`usageAll.cost.${k}`) }}</dt>
                <dd>{{ v }}</dd>
              </div>
            </dl>
          </GxTooltip>
        </span>

        <span v-else-if="c.key === 'ttft'" class="tabular-nums">{{ durationLabel(row.first_token_ms) }}</span>
        <span v-else-if="c.key === 'duration'" class="tabular-nums">{{ durationLabel(row.duration_ms) }}</span>
        <span v-else-if="c.key === 'ip'" class="font-mono text-caption" :title="row.ip_address ?? ''">{{ row.ip_address || '-' }}</span>
        <RowDetailButton v-else-if="c.key === 'actions'" data-test="usage-detail" @click="emit('detail', row)" />
      </div>
    </template>
    <template #empty><slot name="empty" /></template>
  </GxDataTable>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import type { UsageRecord } from '@/api/usageRecords'
import { GxDataTable, GxTag, GxTooltip, type Column } from '@/components/base'
import { formatNumber, RowDetailButton, showEmailUnder } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { alignOf, COLUMN_MAX_WIDTH, COLUMN_MIN_WIDTH, type ColumnSettingsApi, type PlatformColumnKey } from './platformColumns'
import { wallSeconds } from './usageFilters'
import { billingLabel, durationLabel, keyLabel, kindLabel, rowCost } from './usageLabels'

/**
 * The platform call table (AIStack's call-details table): the columns the settings show, in their order and at
 * their widths (drag a header's edge, or focus it and use ←/→); Token is one cell with the split on hover, the cost
 * shows its breakdown on hover. Only the time sorts (the keyset order of the server).
 */
const props = defineProps<{ rows: UsageRecord[]; loading?: boolean; api: ColumnSettingsApi; order: 'asc' | 'desc' }>()
const emit = defineEmits<{ (e: 'detail', row: UsageRecord): void; (e: 'sort', order: 'asc' | 'desc'): void }>()
const { t, te } = useI18n()

const columns = computed<Array<Column & { key: PlatformColumnKey }>>(() =>
  props.api.state.order
    .filter((k) => !props.api.state.hidden.includes(k))
    // The widths are this table's own (inner divs, resizable); the actions column too keeps its own instead of the default 120.
    .map((k) => ({ key: k, label: t(`usageAll.col.${k}`), sortable: k === 'time', class: alignOf(k) === 'right' ? 'text-right' : undefined, width: null }))
)

const upstreamShown = computed(() => !props.api.state.hidden.includes('upstream'))

/** The call time to the second, local (the filter works to the second too). */
const toSecond = (iso: string): string => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : wallSeconds(d).replace('T', ' ')
}

/** Columns take their widths while there are rows; an empty table fits the box, so its message sits in view. */
const sized = computed(() => props.rows.length > 0 || props.loading)
const widthStyle = (k: PlatformColumnKey) => {
  if (!sized.value) return {}
  const w = `${props.api.widthOf(k)}px`
  return { width: w, minWidth: w, maxWidth: w }
}

const tokenRows = (r: UsageRecord): Array<[string, number]> => [
  ['input', r.input_tokens],
  ['output', r.output_tokens],
  ['cacheWrite', r.cache_creation_tokens],
  ['cacheRead', r.cache_read_tokens],
  ['total', r.input_tokens + r.output_tokens + r.cache_creation_tokens + r.cache_read_tokens]
]
const tokenSummary = (r: UsageRecord) => tokenRows(r).map(([k, v]) => `${t(`usageAll.tokens.${k}`)} ${formatNumber(v)}`).join('，')
const costRows = (r: UsageRecord): Array<[string, string]> => [
  ['input', rowCost(r.input_cost)],
  ['output', rowCost(r.output_cost)],
  ['cacheWrite', rowCost(r.cache_creation_cost)],
  ['cacheRead', rowCost(r.cache_read_cost)],
  ['standard', rowCost(r.total_cost)],
  ['rate', `×${r.rate_multiplier}`],
  ['actual', rowCost(r.actual_cost)]
]

/*
 * ---- resizing: pointer drag on a header's edge; the width is stored with the other settings when the drag ends ----
 * One drag at a time: a new one ends the previous. A cancelled pointer (the system took it) ends it too, keeping the
 * width reached so far.
 */
let stop: (() => void) | null = null
function startResize(e: PointerEvent, k: PlatformColumnKey): void {
  stop?.()
  const x0 = e.clientX
  const w0 = props.api.widthOf(k)
  const move = (ev: PointerEvent) => props.api.setWidth(k, w0 + ev.clientX - x0, false)
  const end = () => stop?.()
  stop = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.removeEventListener('pointercancel', end)
    document.body.style.cursor = ''
    stop = null
    props.api.save()
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  document.body.style.cursor = 'col-resize'
}
onBeforeUnmount(() => stop?.())
</script>

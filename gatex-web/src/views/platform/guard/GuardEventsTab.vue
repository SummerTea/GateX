<template>
  <!--
    安全审计 (platform administrator): 旁路记录的每一次命中与处置，只读。
    时间窗口由前端先卡住（MAX_EVENT_RANGE_DAYS），超限直接禁用查询，避免把必然被拒的请求发出去。
  -->
  <section class="gx-card space-y-3 p-4" data-test="guard-events">
    <CardHeader :title="t('guard.events.title')" :subtitle="t('guard.events.subtitle')" class="!mb-0" />

    <form class="grid grid-cols-1 gap-3 md:grid-cols-3" novalidate data-test="guard-events-filter" @submit.prevent="search">
      <GxInput
        v-model="filters.requestID"
        :label="t('guard.events.filter.requestID')"
        data-test="guard-events-filter-request-id"
      />
      <div>
        <span class="gx-form-label">{{ t('guard.events.filter.action') }}</span>
        <GxSelect
          :model-value="filters.action"
          :options="actionOptions"
          :searchable="false"
          :aria-label="t('guard.events.filter.action')"
          data-test="guard-events-filter-action"
          @update:model-value="(value) => (filters.action = String(value ?? '') as Action | '')"
        />
      </div>
      <GxInput
        v-model="dataLevelModel"
        type="number"
        inputmode="numeric"
        min="1"
        max="7"
        step="1"
        :label="t('guard.events.filter.dataLevel')"
        data-test="guard-events-filter-level"
      />
      <GxInput
        v-model="apiKeyIDModel"
        type="number"
        inputmode="numeric"
        min="1"
        step="1"
        :label="t('guard.events.filter.apiKeyID')"
        data-test="guard-events-filter-api-key"
      />
      <GxInput
        v-model="userIDModel"
        type="number"
        inputmode="numeric"
        min="1"
        step="1"
        :label="t('guard.events.filter.userID')"
        data-test="guard-events-filter-user"
      />
      <div>
        <span class="gx-form-label">{{ t('guard.events.filter.range') }}</span>
        <GxDateRangePicker
          v-model:start-date="rangeStart"
          v-model:end-date="rangeEnd"
          data-test="guard-events-filter-range"
        />
        <p v-if="rangeError" class="gx-form-error" data-test="guard-events-filter-range-error">
          {{ t('guard.events.rangeTooLong') }}
        </p>
      </div>
      <div class="flex items-end justify-end gap-2 md:col-span-3">
        <GxButton data-test="guard-events-reset" @click="reset">{{ t('house.filter.reset') }}</GxButton>
        <GxButton type="submit" variant="primary" :disabled="rangeError" data-test="guard-events-search">
          {{ t('house.filter.search') }}
        </GxButton>
      </div>
    </form>

    <GxAlert v-if="error" type="error" data-test="guard-events-error">
      {{ t('guard.events.loadFailed', { message: error }) }}
      <template #action>
        <GxButton size="sm" @click="load">{{ t('guard.common.retry') }}</GxButton>
      </template>
    </GxAlert>

    <div class="overflow-hidden rounded-lg border border-border bg-surface">
      <GxDataTable :columns="columns" :data="rows" :loading="loading" row-key="id" data-test="guard-events-table">
        <template #cell-created_at="{ row }">
          <span class="tabular-nums">{{ formatDateTime(row.created_at) }}</span>
        </template>
        <template #cell-source="{ row }">{{ t(`guard.events.sources.${row.source}`) }}</template>
        <template #cell-protocol="{ row }">{{ row.protocol }}</template>
        <template #cell-endpoint="{ row }">{{ row.endpoint }}</template>
        <template #cell-final_action="{ row }">
          <GxTag :tone="actionTone(row.final_action)">{{ t(`guard.enums.action.${row.final_action}`) }}</GxTag>
        </template>
        <template #cell-data_level="{ row }">{{ t('guard.common.level', { level: row.data_level }) }}</template>
        <template #cell-sensitive_content="{ row }">
          {{ row.sensitive_content ? t('guard.common.yes') : t('guard.common.no') }}
        </template>
        <template #cell-hit_count="{ row }"><span class="tabular-nums">{{ row.hit_count }}</span></template>
        <template #cell-latency_us="{ row }"><span class="tabular-nums">{{ formatNumber(row.latency_us) }}</span></template>
        <template #cell-actions="{ row }">
          <GxButton variant="link" size="sm" data-test="guard-events-detail" @click="openDetail(row as GuardEvent)">
            {{ t('guard.events.detail') }}
          </GxButton>
        </template>
        <template #empty>
          <GxEmptyState :title="t('guard.events.empty')" />
        </template>
      </GxDataTable>
      <GxPagination
        v-if="total > 0"
        :total="total"
        :page="page"
        :page-size="pageSize"
        @update:page="onPage"
        @update:page-size="onPageSize"
      />
    </div>

    <GxDrawer
      :show="detail.open"
      :title="t('guard.events.drawer.title')"
      size="lg"
      @close="detail.open = false"
    >
      <div class="space-y-4" data-test="guard-events-drawer">
        <GxSkeleton v-if="detail.loading" height="160px" />
        <p v-else-if="detail.error" class="text-danger-600" data-test="guard-events-drawer-error">
          {{ t('guard.events.loadFailed', { message: detail.error }) }}
        </p>
        <template v-else-if="detail.event">
          <section class="space-y-2">
            <p class="gx-form-label !mb-0">{{ t('guard.events.drawer.request') }}</p>
            <dl class="grid grid-cols-1 gap-2 md:grid-cols-2">
              <div v-for="item in requestMeta" :key="item.label" class="min-w-0">
                <dt class="text-caption text-fg-muted">{{ item.label }}</dt>
                <dd class="break-all text-body text-fg">{{ item.value }}</dd>
              </div>
            </dl>
          </section>

          <section class="space-y-2 border-t border-border pt-3">
            <p class="gx-form-label !mb-0">{{ t('guard.events.drawer.verdict') }}</p>
            <dl class="grid grid-cols-1 gap-2 md:grid-cols-2">
              <div v-for="item in verdictMeta" :key="item.label" class="min-w-0">
                <dt class="text-caption text-fg-muted">{{ item.label }}</dt>
                <dd class="break-all text-body text-fg">{{ item.value }}</dd>
              </div>
            </dl>
          </section>

          <section class="space-y-2 border-t border-border pt-3">
            <p class="gx-form-label !mb-0">{{ t('guard.events.drawer.excerpt') }}</p>
            <p class="text-caption text-fg-muted">{{ t('guard.events.drawer.excerptHint') }}</p>
            <pre class="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-surface-2 p-2 font-mono text-caption text-fg" data-test="guard-events-drawer-excerpt">{{ detail.event.input_excerpt }}</pre>
          </section>

          <section class="space-y-2 border-t border-border pt-3">
            <p class="gx-form-label !mb-0">{{ t('guard.events.drawer.hits') }}</p>
            <div class="overflow-hidden rounded-lg border border-border bg-surface">
              <GxDataTable :columns="hitColumns" :data="detail.event.hits" :column-settings="false">
                <template #cell-rule="{ row }"><span class="tabular-nums">{{ row.rule_id }}</span></template>
                <template #cell-type="{ row }">{{ row.rule_type }}</template>
                <template #cell-category="{ row }">{{ row.category }}</template>
                <template #cell-action="{ row }">
                  <GxTag :tone="actionTone(row.action)">{{ row.action }}</GxTag>
                </template>
                <template #cell-level="{ row }">{{ t('guard.common.level', { level: row.data_level }) }}</template>
                <template #cell-range="{ row }">
                  <span class="tabular-nums">{{ row.offset }} + {{ row.length }}</span>
                </template>
                <template #cell-preview="{ row }">
                  <code class="font-mono text-caption text-fg-muted">{{ row.preview }}</code>
                </template>
                <template #empty>
                  <GxEmptyState :title="t('guard.events.drawer.noHits')" />
                </template>
              </GxDataTable>
            </div>
          </section>
        </template>
      </div>
    </GxDrawer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ACTIONS,
  MAX_EVENT_RANGE_DAYS,
  getEvent,
  listEvents,
  type Action,
  type GuardEvent
} from '@/api/guard'
import { errorMessage } from '@/api/errors'
import {
  DEFAULT_TABLE_PAGE_SIZE,
  GxAlert,
  GxButton,
  GxDataTable,
  GxDateRangePicker,
  GxDrawer,
  GxEmptyState,
  GxInput,
  GxPagination,
  GxSelect,
  GxSkeleton,
  GxTag,
  type Column
} from '@/components/base'
import { CardHeader, formatDateTime, formatNumber } from '@/components/house'

/**
 * 安全审计：GET /guard/events 与 GET /guard/events/:id。
 * 时间窗口默认最近 7 天，跨度（含首尾）不得超过 MAX_EVENT_RANGE_DAYS，超限时查询按钮禁用。
 */
const { t } = useI18n()

/** 动作的语义色：放行绿、影子灰、告警黄、遮挡品牌色、硬过滤与阻断红。 */
const ACTION_TONES: Record<Action, 'neutral' | 'brand' | 'success' | 'warning' | 'danger'> = {
  allow: 'success',
  shadow: 'neutral',
  warn: 'warning',
  mask: 'brand',
  hard_filter: 'danger',
  block: 'danger'
}
const actionTone = (action: Action) => ACTION_TONES[action] ?? 'neutral'

/** 只保留数字：数字输入框可能被粘贴或输入法带出非数字字符。 */
const digitsOnly = (value: string): string => value.replace(/\D/g, '')

const pad = (n: number): string => String(n).padStart(2, '0')
const formatDay = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

const filters = reactive({
  requestID: '',
  action: '' as Action | '',
  dataLevel: '',
  apiKeyID: '',
  userID: ''
})

const dataLevelModel = computed({
  get: () => filters.dataLevel,
  set: (value: string) => {
    const digits = digitsOnly(value)
    filters.dataLevel = digits === '' ? '' : String(Math.min(7, Math.max(1, Number(digits))))
  }
})
const apiKeyIDModel = computed({
  get: () => filters.apiKeyID,
  set: (value: string) => {
    filters.apiKeyID = digitsOnly(value)
  }
})
const userIDModel = computed({
  get: () => filters.userID,
  set: (value: string) => {
    filters.userID = digitsOnly(value)
  }
})

/** 默认最近 7 天（含今天）。 */
const initialEnd = new Date()
const initialStart = new Date()
initialStart.setDate(initialStart.getDate() - 6)
const rangeStart = ref(formatDay(initialStart))
const rangeEnd = ref(formatDay(initialEnd))

/** 跨度按含首尾两天算：相差天数 + 1。 */
const rangeError = computed(() => {
  const start = Date.parse(`${rangeStart.value}T00:00:00`)
  const end = Date.parse(`${rangeEnd.value}T00:00:00`)
  if (Number.isNaN(start) || Number.isNaN(end)) return false
  return Math.floor((end - start) / 86400000) + 1 > MAX_EVENT_RANGE_DAYS
})

const actionOptions = computed(() => [
  { value: '', label: t('guard.events.filter.all') },
  ...ACTIONS.map((action) => ({ value: action, label: action }))
])

const rows = ref<GuardEvent[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(DEFAULT_TABLE_PAGE_SIZE)
const loading = ref(false)
const error = ref('')
/** 只有最新一次请求可以写状态。 */
let seq = 0

const columns = computed<Column[]>(() => [
  { key: 'created_at', label: t('guard.events.columns.createdAt') },
  { key: 'source', label: t('guard.events.columns.source') },
  { key: 'protocol', label: t('guard.events.columns.protocol') },
  { key: 'endpoint', label: t('guard.events.columns.endpoint') },
  { key: 'final_action', label: t('guard.events.columns.action') },
  { key: 'data_level', label: t('guard.events.columns.level') },
  { key: 'sensitive_content', label: t('guard.events.columns.sensitive') },
  { key: 'hit_count', label: t('guard.events.columns.hitCount') },
  { key: 'latency_us', label: t('guard.events.columns.latency') },
  { key: 'actions', label: t('guard.events.columns.actions') }
])

const hitColumns = computed<Column[]>(() => [
  { key: 'rule', label: t('guard.events.drawer.columns.ruleID') },
  { key: 'type', label: t('guard.events.drawer.columns.type') },
  { key: 'category', label: t('guard.events.drawer.columns.category') },
  { key: 'action', label: t('guard.events.drawer.columns.action') },
  { key: 'level', label: t('guard.events.drawer.columns.level') },
  { key: 'range', label: t('guard.events.drawer.columns.range') },
  { key: 'preview', label: t('guard.events.drawer.columns.preview') }
])

async function load(): Promise<void> {
  if (rangeError.value) return
  const id = ++seq
  loading.value = true
  error.value = ''
  try {
    const res = await listEvents({
      page: page.value,
      page_size: pageSize.value,
      request_id: filters.requestID.trim(),
      final_action: filters.action,
      data_level: filters.dataLevel === '' ? '' : Number(filters.dataLevel),
      api_key_id: filters.apiKeyID === '' ? '' : Number(filters.apiKeyID),
      user_id: filters.userID === '' ? '' : Number(filters.userID),
      from: new Date(`${rangeStart.value}T00:00:00`).toISOString(),
      to: new Date(`${rangeEnd.value}T23:59:59.999`).toISOString()
    })
    if (id !== seq) return
    rows.value = res.items
    total.value = res.total
  } catch (e) {
    if (id !== seq) return
    error.value = errorMessage(e)
  } finally {
    if (id === seq) loading.value = false
  }
}

function search(): void {
  page.value = 1
  void load()
}

function reset(): void {
  filters.requestID = ''
  filters.action = ''
  filters.dataLevel = ''
  filters.apiKeyID = ''
  filters.userID = ''
  rangeStart.value = formatDay(initialStart)
  rangeEnd.value = formatDay(initialEnd)
  search()
}

function onPage(next: number): void {
  page.value = next
  void load()
}
function onPageSize(size: number): void {
  pageSize.value = size
  page.value = 1
  void load()
}

const detail = reactive({
  open: false,
  loading: false,
  error: '',
  event: null as GuardEvent | null
})

async function openDetail(row: GuardEvent): Promise<void> {
  detail.open = true
  detail.event = null
  detail.error = ''
  detail.loading = true
  try {
    detail.event = await getEvent(row.id)
  } catch (e) {
    detail.error = errorMessage(e)
  } finally {
    detail.loading = false
  }
}

const requestMeta = computed<Array<{ label: string; value: string }>>(() => {
  const event = detail.event
  if (!event) return []
  return [
    { label: t('guard.events.drawer.requestID'), value: event.request_id },
    { label: t('guard.events.drawer.source'), value: t(`guard.events.sources.${event.source}`) },
    { label: t('guard.events.drawer.protocol'), value: event.protocol },
    { label: t('guard.events.drawer.endpoint'), value: event.endpoint },
    { label: t('guard.events.drawer.model'), value: event.model || t('guard.common.none') },
    {
      label: t('guard.events.drawer.apiKeyID'),
      value: event.api_key_id === null ? t('guard.common.none') : String(event.api_key_id)
    },
    {
      label: t('guard.events.drawer.userID'),
      value: event.user_id === null ? t('guard.common.none') : String(event.user_id)
    },
    {
      label: t('guard.events.drawer.groupID'),
      value: event.group_id === null ? t('guard.common.none') : String(event.group_id)
    },
    { label: t('guard.events.drawer.createdAt'), value: formatDateTime(event.created_at) }
  ]
})

const verdictMeta = computed<Array<{ label: string; value: string }>>(() => {
  const event = detail.event
  if (!event) return []
  return [
    { label: t('guard.events.drawer.finalAction'), value: t(`guard.enums.action.${event.final_action}`) },
    { label: t('guard.events.drawer.dataLevel'), value: t('guard.common.level', { level: event.data_level }) },
    {
      label: t('guard.events.drawer.sensitive'),
      value: event.sensitive_content ? t('guard.common.yes') : t('guard.common.no')
    },
    { label: t('guard.events.drawer.hitCount'), value: formatNumber(event.hit_count) },
    { label: t('guard.events.drawer.latency'), value: `${formatNumber(event.latency_us)} µs` },
    { label: t('guard.events.drawer.snapshotVersion'), value: `v${event.snapshot_version}` }
  ]
})

onMounted(() => {
  void load()
})
</script>

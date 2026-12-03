<template>
  <!--
    安全审计 (platform administrator): 旁路记录的每一次命中与处置，只读。
    时间窗口由前端先卡住（MAX_EVENT_RANGE_DAYS），超限时拦住查询并给出提示，避免把必然被拒的请求发出去。
  -->
  <section class="gx-card space-y-3 p-4" data-test="guard-events">
    <CardHeader :title="t('guard.events.title')" :subtitle="t('guard.events.subtitle')" class="!mb-0" />

    <QueryFilter @search="search" @reset="reset">
      <QueryField :label="t('guard.events.filter.user')" :active="filters.personID !== null || filters.userID !== null">
        <template #default="{ id }">
          <GuardUserSelect :id="id" v-model="userFilterValue" />
        </template>
      </QueryField>
      <QueryField :label="t('guard.events.filter.apiKey')" :active="filters.apiKeyID !== null">
        <template #default="{ id }">
          <GuardAPIKeySelect :id="id" v-model="filters.apiKeyID" :person-id="filters.personID ?? ''" />
        </template>
      </QueryField>
      <QueryField :label="t('guard.events.filter.requestID')">
        <template #default="{ id }">
          <GxInput :id="id" v-model="filters.requestID" autocomplete="off" data-test="guard-events-filter-request-id" />
        </template>
      </QueryField>
      <QueryField :label="t('guard.events.filter.action')">
        <template #default="{ id }">
          <GxSelect :id="id" :model-value="filters.action" :options="actionOptions" :searchable="false" :aria-label="t('guard.events.filter.action')" data-test="guard-events-filter-action" @update:model-value="(value) => (filters.action = String(value ?? '') as Action | '')" />
        </template>
      </QueryField>
      <QueryField :label="t('guard.events.filter.dataLevel')" :active="filters.dataLevel !== ''">
        <template #default="{ id }">
          <GxSelect
            :id="id"
            :model-value="filters.dataLevel"
            :options="levelOptions"
            :searchable="false"
            :aria-label="t('guard.events.filter.dataLevel')"
            data-test="guard-events-filter-level"
            @update:model-value="(v) => (filters.dataLevel = String(v ?? ''))"
          />
        </template>
      </QueryField>
      <QueryField :label="t('guard.events.filter.range')" :active="rangeDeviates">
        <template #default="{ id }">
          <GxDateRangePicker :id="id" v-model:start-date="rangeStart" v-model:end-date="rangeEnd" data-test="guard-events-filter-range" />
        </template>
      </QueryField>
    </QueryFilter>

    <p v-if="rangeError" class="gx-form-error" data-test="guard-events-filter-range-error">
      {{ t('guard.events.rangeTooLong') }}
    </p>

    <div class="overflow-hidden rounded-lg border border-border bg-surface">
      <GxDataTable :columns="columns" :data="rows" :loading="loading" row-key="id" data-test="guard-events-table">
        <template #cell-created_at="{ row }">
          <span class="tabular-nums">{{ formatDateTime(row.created_at) }}</span>
        </template>
        <template #cell-owner="{ row }">
          <!-- 上行「谁」，下行「用哪把 Key」：两行都靠上对齐，行高只由这两行决定（不加额外间距）。 -->
          <div v-if="row.user_display_name || row.user_id !== null || row.api_key_name || row.api_key_id !== null" class="min-w-0 max-w-[240px]" data-test="guard-events-owner">
            <div v-if="row.user_display_name || row.user_id !== null" class="flex min-w-0 items-baseline gap-1">
              <span class="truncate font-medium text-fg">{{ row.user_display_name || `#${row.user_id}` }}</span>
              <span v-if="row.user_email" class="truncate text-caption text-fg-muted">{{ row.user_email }}</span>
            </div>
            <div v-if="row.api_key_name || row.api_key_id !== null" class="flex min-w-0 items-baseline gap-1">
              <span class="truncate text-fg">{{ row.api_key_name || `#${row.api_key_id}` }}</span>
              <span v-if="row.api_key_deleted" class="shrink-0 text-caption text-fg-muted">{{ t('guard.events.filter.apiKeyDeleted') }}</span>
              <code v-if="row.api_key_prefix" class="truncate font-mono text-caption text-fg-muted">{{ row.api_key_prefix }}</code>
            </div>
          </div>
          <span v-else class="text-fg-muted">{{ t('guard.common.none') }}</span>
        </template>
        <template #cell-source="{ row }">{{ t(`guard.events.sources.${row.source}`) }}</template>
        <template #cell-endpoint="{ row }">
          <div class="min-w-0 max-w-[280px]" data-test="guard-events-endpoint">
            <p class="text-caption text-fg-muted">{{ protocolLabel(row.protocol) }}</p>
            <p class="whitespace-normal break-all font-mono text-body text-fg">{{ row.endpoint }}</p>
          </div>
        </template>
        <template #cell-final_action="{ row }">
          <GxTag :tone="actionTone(row.final_action)">{{ t(`guard.enums.action.${row.final_action}`) }}</GxTag>
        </template>
        <template #cell-data_level="{ row }">
          <span :title="t(`guard.enums.dataLevelOptions.${row.data_level}`)">{{ t('guard.common.level', { level: row.data_level }) }}</span>
        </template>
        <template #cell-sensitive_content="{ row }">
          {{ row.sensitive_content ? t('guard.common.yes') : t('guard.common.no') }}
        </template>
        <template #cell-hit_count="{ row }"><span class="tabular-nums">{{ row.hit_count }}</span></template>
        <template #cell-actions="{ row }">
          <GxButton variant="link" size="sm" data-test="guard-events-detail" @click="openDetail(row as GuardEvent)">
            {{ t('guard.events.detail') }}
          </GxButton>
        </template>
        <template #empty>
          <TableEmpty :error="error" :filtered="filtered" :title="t('guard.events.empty')" @retry="load" @reset="reset" />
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
                <dd class="break-all text-body text-fg">
                  <span v-if="item.requestId" class="flex min-w-0 items-center gap-1">
                    <RouterLink
                      :to="usageLinkOf(item.requestId, detail.event?.created_at)"
                      class="min-w-0 truncate text-link hover:text-link-hover"
                      :title="t('guard.events.drawer.toUsage')"
                      data-test="guard-events-drawer-request-link"
                    >
                      {{ item.value }}
                    </RouterLink>
                    <CopyButton :value="item.requestId" :label="t('guard.events.drawer.copyRequestID')" />
                  </span>
                  <span v-else>{{ item.value }}</span>
                  <span v-if="item.sub" class="block text-caption text-fg-muted">{{ item.sub }}</span>
                </dd>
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
                <template #cell-type="{ row }">{{ t(`guard.enums.ruleType.${row.rule_type}`) }}</template>
                <template #cell-category="{ row }">{{ categoryLabel(row.category) }}</template>
                <template #cell-action="{ row }">
                  <GxTag :tone="actionTone(row.action)">{{ t(`guard.enums.action.${row.action}`) }}</GxTag>
                </template>
                <template #cell-level="{ row }">
                  <span :title="t(`guard.enums.dataLevelOptions.${row.data_level}`)">{{ t('guard.common.level', { level: row.data_level }) }}</span>
                </template>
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
import { RouterLink } from 'vue-router'
import {
  ACTIONS,
  DATA_LEVELS,
  MAX_EVENT_RANGE_DAYS,
  getEvent,
  listEvents,
  type Action,
  type GuardEvent
} from '@/api/guard'
import { errorMessage } from '@/api/errors'
import {
  DEFAULT_TABLE_PAGE_SIZE,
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
import { CardHeader, CopyButton, QueryField, QueryFilter, TableEmpty, formatDateTime, formatNumber } from '@/components/house'
import { displayRequestId, usageLinkOf } from '../ops/usageLink'
import GuardAPIKeySelect from './GuardAPIKeySelect.vue'
import GuardUserSelect from './GuardUserSelect.vue'

/**
 * 安全审计：GET /guard/events 与 GET /guard/events/:id。
 * 时间窗口默认最近 7 天，跨度（含首尾）不得超过 MAX_EVENT_RANGE_DAYS，超限时拦住查询并给出提示。
 */
const { t, te } = useI18n()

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

/** 协议显示友好名；未知协议回退原值，不隐藏信息。 */
function protocolLabel(protocol: string): string {
  const key = `guard.enums.protocol.${protocol}`
  return te(key) ? t(key) : protocol
}

/** 分类是自由文本（词表导入写 content_* 系列），未知分类回退显示原值。 */
function categoryLabel(category: string): string {
  const key = `guard.enums.category.${category}`
  return te(key) ? t(key) : category
}

const pad = (n: number): string => String(n).padStart(2, '0')
const formatDay = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

/**
 * 三个身份筛选互斥地落在两个服务端字段上：选中自然人写 person_id（服务端优先），手输 ID 写 user_id。
 * 空值一律用 null，`clean()` 会把它们剔出 query。
 */
const filters = reactive({
  requestID: '',
  action: '' as Action | '',
  dataLevel: '',
  personID: null as number | null,
  userID: null as number | null,
  apiKeyID: null as number | null
})

/** 用户选择器的值：`person:<id>` / `user:<id>`，拆回上面两个字段。 */
const userFilterValue = computed<string | null>({
  get: () => {
    if (filters.personID !== null) return `person:${filters.personID}`
    if (filters.userID !== null) return `user:${filters.userID}`
    return null
  },
  set: (value) => {
    filters.personID = null
    filters.userID = null
    if (!value) return
    const id = Number(value.slice(value.indexOf(':') + 1))
    if (!Number.isInteger(id) || id <= 0) return
    if (value.startsWith('person:')) filters.personID = id
    else if (value.startsWith('user:')) filters.userID = id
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

/** 当前区间是否偏离默认的「最近 7 天」。 */
const rangeDeviates = computed(
  () => rangeStart.value !== formatDay(initialStart) || rangeEnd.value !== formatDay(initialEnd)
)

/** 有任一筛选条件生效：空态据此区分「没有数据」与「没有匹配结果」。 */
const filtered = computed(
  () =>
    !!filters.requestID ||
    filters.action !== '' ||
    filters.dataLevel !== '' ||
    filters.apiKeyID !== null ||
    filters.personID !== null ||
    filters.userID !== null ||
    rangeDeviates.value
)

const actionOptions = computed(() => [
  { value: '', label: t('guard.events.filter.all') },
  ...ACTIONS.map((action) => ({ value: action, label: t(`guard.enums.action.${action}`) }))
])
/** 密级筛选：简短中文标签，避免把筛选栏撑宽。 */
const levelOptions = computed(() => [
  { value: '', label: t('guard.events.filter.all') },
  ...DATA_LEVELS.map((level) => ({ value: String(level), label: t(`guard.enums.dataLevelShort.${level}`) }))
])

const rows = ref<GuardEvent[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(DEFAULT_TABLE_PAGE_SIZE)
const loading = ref(false)
const error = ref('')
/** 只有最新一次请求可以写状态。 */
let seq = 0

/**
 * 9 列：协议与入口合成一列（省一列给「用户 / API Key」），耗时只在详情抽屉里看，
 * 避免 11 列在 1280px 下横向滚动。
 */
const columns = computed<Column[]>(() => [
  { key: 'created_at', label: t('guard.events.columns.createdAt') },
  { key: 'owner', label: t('guard.events.columns.owner') },
  { key: 'source', label: t('guard.events.columns.source') },
  { key: 'endpoint', label: t('guard.events.columns.protocolEndpoint') },
  { key: 'final_action', label: t('guard.events.columns.action') },
  { key: 'data_level', label: t('guard.events.columns.level') },
  { key: 'sensitive_content', label: t('guard.events.columns.sensitive') },
  { key: 'hit_count', label: t('guard.events.columns.hitCount') },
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
      api_key_id: filters.apiKeyID ?? '',
      person_id: filters.personID ?? '',
      user_id: filters.userID ?? '',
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
  // QueryFilter 的搜索按钮是它内部的 submit，无法从外面 disable：超限时在这里拦住，绝不发请求。
  if (rangeError.value) return
  page.value = 1
  void load()
}

function reset(): void {
  filters.requestID = ''
  filters.action = ''
  filters.dataLevel = ''
  filters.apiKeyID = null
  filters.personID = null
  filters.userID = null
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

/** 详情抽屉「请求信息」的一项：`sub` 是第二行小字，`requestId` 有值时该行渲染成跳转 + 复制。 */
interface RequestMetaItem {
  label: string
  value: string
  sub?: string
  requestId?: string
}

/**
 * 「名称 + ID」双行：上行名称（查不到名称时回落 `#ID`），下行 `#ID · 附加信息`（邮箱 / Key 前缀）。
 * 名称与 ID 都没有时只显示占位符，不编造。
 */
function identityMeta(name: string, id: number | null, extra: string): { value: string; sub: string } {
  const tag = id === null ? '' : `#${id}`
  if (!name) return { value: tag || t('guard.common.none'), sub: extra }
  return { value: name, sub: [tag, extra].filter(Boolean).join(' · ') }
}

const requestMeta = computed<RequestMetaItem[]>(() => {
  const event = detail.event
  if (!event) return []
  const user = identityMeta(event.user_display_name, event.user_id, event.user_email)
  // A soft-deleted key keeps its name, so the deleted marker rides along in the sub line.
  const keyExtra = [event.api_key_prefix, event.api_key_deleted ? t('guard.events.filter.apiKeyDeleted') : '']
    .filter(Boolean)
    .join(' · ')
  const apiKey = identityMeta(event.api_key_name, event.api_key_id, keyExtra)
  return [
    {
      label: t('guard.events.drawer.requestID'),
      value: displayRequestId(event.request_id),
      requestId: event.request_id
    },
    { label: t('guard.events.drawer.source'), value: t(`guard.events.sources.${event.source}`) },
    { label: t('guard.events.drawer.protocol'), value: protocolLabel(event.protocol) },
    { label: t('guard.events.drawer.endpoint'), value: event.endpoint },
    { label: t('guard.events.drawer.model'), value: event.model || t('guard.common.none') },
    { label: t('guard.events.drawer.user'), value: user.value, sub: user.sub },
    { label: t('guard.events.drawer.team'), value: event.team_name || t('guard.common.none') },
    { label: t('guard.events.drawer.apiKey'), value: apiKey.value, sub: apiKey.sub },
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

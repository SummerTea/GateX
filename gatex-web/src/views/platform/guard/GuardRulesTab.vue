<template>
  <!--
    检测规则 (platform administrator): the rule store is a draft — nothing here reaches the gateway until a snapshot is
    published, so the tab says so first. Filter bar, the table with row selection, and the two modals that write.
  -->
  <div class="space-y-3" data-test="guard-rules-tab">
    <GxAlert type="info" data-test="guard-rules-draft-hint">{{ t('guard.rules.draftHint') }}</GxAlert>

    <!-- 筛选栏：改动即重新查询，页码回到 1 -->
    <div class="flex flex-wrap items-end gap-3" data-test="guard-rules-filters">
      <div class="w-36">
        <span class="gx-form-label">{{ t('guard.rules.filter.ruleType') }}</span>
        <GxSelect
          :model-value="filters.rule_type"
          :options="typeOptions"
          :searchable="false"
          :aria-label="t('guard.rules.filter.ruleType')"
          data-test="guard-rules-filter-rule-type"
          @update:model-value="(v) => setFilter('rule_type', v as RuleType | '')"
        />
      </div>
      <div class="w-36">
        <span class="gx-form-label">{{ t('guard.rules.filter.category') }}</span>
        <GxInput
          :model-value="filters.category"
          :placeholder="t('guard.rules.filter.all')"
          autocomplete="off"
          data-test="guard-rules-filter-category"
          @update:model-value="(v) => setFilter('category', v)"
        />
      </div>
      <div class="w-32">
        <span class="gx-form-label">{{ t('guard.rules.filter.action') }}</span>
        <GxSelect
          :model-value="filters.action"
          :options="actionOptions"
          :searchable="false"
          :aria-label="t('guard.rules.filter.action')"
          data-test="guard-rules-filter-action"
          @update:model-value="(v) => setFilter('action', v as Action | '')"
        />
      </div>
      <div class="w-28">
        <span class="gx-form-label">{{ t('guard.rules.filter.dataLevel') }}</span>
        <GxSelect
          :model-value="filters.data_level"
          :options="levelOptions"
          :searchable="false"
          :aria-label="t('guard.rules.filter.dataLevel')"
          data-test="guard-rules-filter-data-level"
          @update:model-value="(v) => setFilter('data_level', v as number | '')"
        />
      </div>
      <div class="w-28">
        <span class="gx-form-label">{{ t('guard.rules.filter.enabled') }}</span>
        <GxSelect
          :model-value="filters.enabled"
          :options="enabledOptions"
          :searchable="false"
          :aria-label="t('guard.rules.filter.enabled')"
          data-test="guard-rules-filter-enabled"
          @update:model-value="(v) => setFilter('enabled', v as boolean | '')"
        />
      </div>
      <div class="w-64">
        <span class="gx-form-label">{{ t('guard.rules.filter.keyword') }}</span>
        <GxInput
          v-model="filters.keyword"
          :placeholder="t('guard.rules.filter.keyword')"
          :maxlength="MAX_RULE_KEYWORD"
          autocomplete="off"
          data-test="guard-rules-filter-keyword"
        />
      </div>
    </div>

    <!-- 工具栏：选中后出现批量删除 -->
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-2">
        <template v-if="selectedKeys.length > 0">
          <span class="text-caption text-fg-muted" data-test="guard-rules-selected">
            {{ t('guard.rules.selected', { n: selectedKeys.length }) }}
          </span>
          <GxButton
            danger
            :disabled="!canBatchDelete"
            :title="batchDeleteBlockedReason || undefined"
            data-test="guard-rules-batch-delete"
            @click="openBatchDelete"
          >
            {{ t('guard.rules.batchDelete') }}
          </GxButton>
          <span v-if="batchDeleteBlockedReason" class="text-caption text-danger-600" data-test="guard-rules-batch-delete-hint">
            {{ batchDeleteBlockedReason }}
          </span>
        </template>
      </div>
      <div class="flex items-center gap-2">
        <GxButton data-test="guard-rules-import" @click="importOpen = true">{{ t('guard.rules.import') }}</GxButton>
        <GxButton variant="primary" data-test="guard-rules-create" @click="openCreate">{{ t('guard.rules.create') }}</GxButton>
      </div>
    </div>

    <GxAlert v-if="error" type="error" data-test="guard-rules-error">
      <span>{{ t('guard.rules.loadFailed', { message: error }) }}</span>
      <template #action>
        <GxButton size="sm" @click="load">{{ t('guard.common.retry') }}</GxButton>
      </template>
    </GxAlert>

    <div class="overflow-hidden rounded-lg border border-border bg-surface" data-test="guard-rules-table">
      <GxDataTable
        v-model:selected-keys="selectedKeys"
        :columns="columns"
        :data="items"
        :loading="loading"
        row-key="id"
        selectable
      >
        <template #cell-rule_type="{ row }">
          <GxTag tone="neutral">{{ t(`guard.enums.ruleType.${row.rule_type}`) }}</GxTag>
        </template>
        <template #cell-category="{ row }">{{ row.category || t('guard.common.none') }}</template>
        <template #cell-name="{ row }"><span class="font-medium text-fg">{{ row.name }}</span></template>
        <template #cell-pattern="{ row }">
          <span :title="row.pattern" data-test="guard-rules-pattern">{{ preview(row.pattern) }}</span>
        </template>
        <template #cell-action="{ row }">{{ t(`guard.enums.action.${row.action}`) }}</template>
        <template #cell-data_level="{ row }">{{ t('guard.common.level', { level: row.data_level }) }}</template>
        <template #cell-priority="{ row }"><span class="tabular-nums">{{ row.priority }}</span></template>
        <template #cell-enabled="{ row }">
          <GxTag :tone="row.enabled ? 'success' : 'neutral'">
            {{ row.enabled ? t('guard.rules.filter.enabledOnly') : t('guard.rules.filter.disabledOnly') }}
          </GxTag>
        </template>
        <template #cell-updated_at="{ row }">
          <span class="tabular-nums">{{ formatDateTime(row.updated_at) }}</span>
        </template>
        <template #cell-actions="{ row }">
          <div class="flex items-center justify-end gap-1">
            <GxButton variant="text" size="sm" :data-test="`guard-rules-edit-${row.id}`" @click="openEdit(row as GuardRule)">
              {{ t('guard.common.edit') }}
            </GxButton>
            <GxButton
              variant="text"
              size="sm"
              danger
              :disabled="row.rule_type === 'builtin'"
              :title="row.rule_type === 'builtin' ? t('guard.rules.builtinProtected') : undefined"
              :data-test="`guard-rules-delete-${row.id}`"
              @click="askDelete(row as GuardRule)"
            >
              {{ t('guard.common.delete') }}
            </GxButton>
          </div>
        </template>
        <template #empty>
          <GxEmptyState :title="t('guard.rules.empty')" />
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

    <GuardRuleModal v-model:show="ruleModalOpen" :rule="editing" @saved="load" />
    <GuardBatchImportModal v-model:show="importOpen" @imported="load" />

    <!-- 单条删除 -->
    <GxConfirmDialog
      :show="!!deleteTarget"
      danger
      :title="t('guard.rules.deleteConfirm')"
      :message="t('guard.rules.deleteConfirmBody')"
      :confirm-text="t('guard.common.delete')"
      :cancel-text="t('guard.common.cancel')"
      @confirm="confirmDelete"
      @cancel="deleteTarget = null"
    />

    <!-- 批量删除：正文按是否排除了内置规则切换 -->
    <GxConfirmDialog
      :show="batchConfirmOpen"
      danger
      :title="t('guard.rules.batchDeleteConfirm')"
      :message="batchMessage"
      :confirm-text="t('guard.common.delete')"
      :cancel-text="t('guard.common.cancel')"
      @confirm="confirmBatchDelete"
      @cancel="batchConfirmOpen = false"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import {
  MAX_BATCH_DELETE,
  MAX_RULE_KEYWORD,
  RULE_ACTIONS,
  RULE_TYPES,
  batchDeleteRules,
  deleteRule,
  listRules,
  type Action,
  type GuardRule,
  type RuleType
} from '@/api/guard'
import { errorMessage } from '@/api/errors'
import {
  GxAlert,
  GxButton,
  GxConfirmDialog,
  GxDataTable,
  GxEmptyState,
  GxInput,
  GxPagination,
  GxSelect,
  GxTag,
  useToast,
  type Column
} from '@/components/base'
import { formatDateTime } from '@/components/house'
import GuardRuleModal from './GuardRuleModal.vue'
import GuardBatchImportModal from './GuardBatchImportModal.vue'

const { t } = useI18n()
const toast = useToast()

/** 内容列截断长度：表格里只给一眼能认出的前缀，完整内容在 title 里。 */
const PATTERN_PREVIEW = 40
/** 关键词输入的防抖间隔（毫秒）。 */
const KEYWORD_DEBOUNCE_MS = 300

const LEVELS = [1, 2, 3, 4, 5, 6, 7] as const

const filters = reactive<{
  rule_type: RuleType | ''
  category: string
  action: Action | ''
  data_level: number | ''
  enabled: boolean | ''
  keyword: string
}>({ rule_type: '', category: '', action: '', data_level: '', enabled: '', keyword: '' })

const items = ref<GuardRule[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const loading = ref(false)
const error = ref('')
const selectedKeys = ref<Array<string | number>>([])

const ruleModalOpen = ref(false)
const editing = ref<GuardRule | null>(null)
const importOpen = ref(false)
const deleteTarget = ref<GuardRule | null>(null)
const batchConfirmOpen = ref(false)

const typeOptions = computed(() => [
  { value: '', label: t('guard.rules.filter.all') },
  ...RULE_TYPES.map((type) => ({ value: type, label: type }))
])
const actionOptions = computed(() => [
  { value: '', label: t('guard.rules.filter.all') },
  ...RULE_ACTIONS.map((action) => ({ value: action, label: action }))
])
const levelOptions = computed(() => [
  { value: '', label: t('guard.rules.filter.all') },
  ...LEVELS.map((level) => ({ value: level, label: t('guard.common.level', { level }) }))
])
const enabledOptions = computed(() => [
  { value: '', label: t('guard.rules.filter.all') },
  { value: true, label: t('guard.rules.filter.enabledOnly') },
  { value: false, label: t('guard.rules.filter.disabledOnly') }
])

const columns = computed<Column[]>(() => [
  { key: 'rule_type', label: t('guard.rules.columns.type'), width: 96 },
  { key: 'category', label: t('guard.rules.columns.category'), width: 110 },
  { key: 'name', label: t('guard.rules.columns.name') },
  { key: 'pattern', label: t('guard.rules.columns.pattern') },
  { key: 'action', label: t('guard.rules.columns.action'), width: 96 },
  { key: 'data_level', label: t('guard.rules.columns.level'), width: 80 },
  { key: 'priority', label: t('guard.rules.columns.priority'), width: 88 },
  { key: 'enabled', label: t('guard.rules.columns.enabled'), width: 88 },
  { key: 'updated_at', label: t('guard.rules.columns.updatedAt'), width: 168 },
  { key: 'actions', label: t('guard.rules.columns.actions') }
])

/** 当前页里的内置规则 id：批量删除前必须把它们排除掉。 */
const builtinIds = computed(() => new Set(items.value.filter((r) => r.rule_type === 'builtin').map((r) => r.id)))
const deletable = computed(() => selectedKeys.value.filter((id) => !builtinIds.value.has(Number(id))))
const canBatchDelete = computed(() => deletable.value.length > 0 && deletable.value.length <= MAX_BATCH_DELETE)
/** 不能批量删除时给出的原因（全部是内置规则）。 */
const batchDeleteBlockedReason = computed(() => {
  if (selectedKeys.value.length === 0) return ''
  if (deletable.value.length === 0) return t('guard.rules.batchDeleteAllBuiltin')
  if (deletable.value.length > MAX_BATCH_DELETE) {
    return t('guard.rules.batchDeleteTooMany', { max: MAX_BATCH_DELETE, n: deletable.value.length })
  }
  return ''
})
const batchMessage = computed(() => {
  const excluded = selectedKeys.value.length - deletable.value.length
  return excluded > 0
    ? t('guard.rules.batchDeleteExcluded', { n: excluded, m: deletable.value.length })
    : t('guard.rules.batchDeleteBody', { n: deletable.value.length })
})

function preview(pattern: string): string {
  if (!pattern) return t('guard.common.none')
  return pattern.length > PATTERN_PREVIEW ? `${pattern.slice(0, PATTERN_PREVIEW)}…` : pattern
}

let controller: AbortController | null = null
let keywordTimer: ReturnType<typeof setTimeout> | null = null

/** 读一页规则；只有最新一次请求能写状态，旧请求被中止。 */
async function load(): Promise<void> {
  controller?.abort()
  const mine = (controller = new AbortController())
  loading.value = true
  error.value = ''
  selectedKeys.value = []
  try {
    const res = await listRules(
      {
        page: page.value,
        page_size: pageSize.value,
        rule_type: filters.rule_type,
        category: filters.category.trim(),
        action: filters.action,
        data_level: filters.data_level,
        enabled: filters.enabled,
        keyword: filters.keyword.trim()
      },
      mine.signal
    )
    if (mine.signal.aborted) return
    items.value = res.items
    total.value = res.total
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    items.value = []
    total.value = 0
    error.value = errorMessage(e)
  } finally {
    if (controller === mine) {
      controller = null
      loading.value = false
    }
  }
}

/** 筛选改动：页码回到 1 再查。 */
function setFilter<K extends keyof typeof filters>(key: K, value: (typeof filters)[K]): void {
  filters[key] = value
  page.value = 1
  void load()
}

// 关键词是打字输入：防抖后再查，避免每个字符一次请求。
watch(
  () => filters.keyword,
  () => {
    if (keywordTimer) clearTimeout(keywordTimer)
    keywordTimer = setTimeout(() => {
      keywordTimer = null
      page.value = 1
      void load()
    }, KEYWORD_DEBOUNCE_MS)
  }
)

function onPage(next: number): void {
  page.value = next
  void load()
}

function onPageSize(next: number): void {
  pageSize.value = next
  page.value = 1
  void load()
}

function openCreate(): void {
  editing.value = null
  ruleModalOpen.value = true
}

function openEdit(rule: GuardRule): void {
  editing.value = rule
  ruleModalOpen.value = true
}

function askDelete(rule: GuardRule): void {
  if (rule.rule_type === 'builtin') return
  deleteTarget.value = rule
}

async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value
  deleteTarget.value = null
  if (!target) return
  try {
    await deleteRule(target.id)
    toast.success(t('guard.rules.deleted', { n: 1 }))
  } catch (e) {
    toast.error(errorMessage(e))
  }
  await load()
}

function openBatchDelete(): void {
  if (!canBatchDelete.value) return
  batchConfirmOpen.value = true
}

async function confirmBatchDelete(): Promise<void> {
  const ids = deletable.value.map(Number)
  batchConfirmOpen.value = false
  if (ids.length === 0) return
  try {
    const deleted = await batchDeleteRules(ids)
    toast.success(t('guard.rules.deleted', { n: deleted }))
  } catch (e) {
    toast.error(errorMessage(e))
  }
  await load()
}

onMounted(load)
onBeforeUnmount(() => {
  controller?.abort()
  controller = null
  if (keywordTimer) clearTimeout(keywordTimer)
  keywordTimer = null
})
</script>

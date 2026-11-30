<template>
  <QueryFilter @search="onSearch" @reset="onReset">
    <QueryField :label="t('usage.filter.range')">
      <template #default>
        <GxDateRangePicker :start-date="range.from" :end-date="range.to" @change="(r) => apply({ range: { from: r.startDate, to: r.endDate } })" />
      </template>
    </QueryField>
    <QueryField :label="t('usage.filter.key')">
      <template #default="{ id }">
        <GxSelect :id="id" :aria-label="t('usage.filter.key')" :model-value="filters.key === null ? '' : String(filters.key)" :options="keyChoices" @update:model-value="(v) => apply({ key: v === '' ? null : Number(v) })" />
      </template>
    </QueryField>
    <QueryField :label="t('usage.filter.model')">
      <template #default="{ id }">
        <GxInput :id="id" :model-value="filters.model" :placeholder="t('usage.filter.modelPlaceholder')" autocomplete="off" @update:model-value="(v) => emit('draft', { model: String(v) })" />
      </template>
    </QueryField>
    <template v-if="mode === 'calls'">
      <QueryField :label="t('usage.filter.kind')">
        <template #default="{ id }">
          <GxSelect :id="id" :aria-label="t('usage.filter.kind')" :model-value="filters.kind ?? ''" :options="kindChoices" :searchable="false" @update:model-value="(v) => apply({ kind: v })" />
        </template>
      </QueryField>
      <QueryField :label="t('usage.filter.billing')">
        <template #default="{ id }">
          <GxSelect :id="id" :aria-label="t('usage.filter.billing')" :model-value="filters.billing ?? ''" :options="billingChoices" :searchable="false" @update:model-value="(v) => apply({ billing: v })" />
        </template>
      </QueryField>
    </template>
    <template v-else>
      <QueryField :label="t('usage.filter.status')">
        <template #default="{ id }">
          <GxInput :id="id" :model-value="statusText" :error="statusError" inputmode="numeric" maxlength="3" autocomplete="off" data-test="status-input" @update:model-value="onStatusInput" />
        </template>
      </QueryField>
      <QueryField :label="t('usage.filter.category')">
        <template #default="{ id }">
          <GxSelect :id="id" :aria-label="t('usage.filter.category')" :model-value="filters.category ?? ''" :options="categoryChoices" :searchable="false" @update:model-value="(v) => apply({ category: v })" />
        </template>
      </QueryField>
    </template>
    <template v-if="$slots.extra" #extra><slot name="extra" /></template>
  </QueryFilter>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxDateRangePicker, GxInput, GxSelect } from '@/components/base'
import { QueryField, QueryFilter } from '@/components/house'
import { REQUEST_TYPES, USAGE_ERROR_CATEGORIES } from '@/api/usageRecords'
import { effectiveRange } from './usageFilters'

/**
 * The filter bar of a call list or an error list. It edits the draft `filters` it is given and reports
 * what to commit; where the data comes from is the page's business (see usageSource.ts).
 */
const props = defineProps<{
  mode: 'calls' | 'errors'
  /** The draft of the list page (useListPage `filters`). */
  filters: { range: { from: string; to: string }; key: number | null; model: string; kind?: string; billing?: string; status?: number | null; category?: string }
  keyOptions: Array<{ value: number; label: string }>
}>()
const emit = defineEmits<{
  (e: 'search'): void
  (e: 'reset'): void
  /** Commit these fields (and the rest of the draft) now. */
  (e: 'apply', patch: Record<string, unknown>): void
  /** Edit the draft only; 搜索 commits it. */
  (e: 'draft', patch: Record<string, unknown>): void
}>()
const { t } = useI18n()

/*
 * ---- status code (错误请求) ----
 * The text as typed, next to the numeric draft. Something that is not a status code (100 to 599) is never
 * turned into "no filter" behind the user's back: the draft keeps its last valid value, the field says
 * what is wrong, and nothing is searched or applied from this bar until it is corrected or emptied.
 */
const statusText = ref(props.filters.status == null ? '' : String(props.filters.status))
const statusError = ref('')
/** '' = no filter; otherwise the code, or undefined when the text is not one. */
const parseStatus = (s: string): number | null | undefined => {
  const v = s.trim()
  if (v === '') return null
  return /^[1-5]\d{2}$/.test(v) ? Number(v) : undefined
}
// The draft changed from outside (URL, reset, back/forward): show it.
watch(
  () => props.filters.status,
  (v) => {
    if (parseStatus(statusText.value) === (v ?? null)) return
    statusText.value = v == null ? '' : String(v)
    statusError.value = ''
  }
)

function onStatusInput(v: string | number): void {
  statusText.value = String(v)
  const parsed = parseStatus(statusText.value)
  if (parsed === undefined) return
  statusError.value = ''
  emit('draft', { status: parsed })
}

/** False (and the message shown) while the status text is not a status code. */
function valid(): boolean {
  if (props.mode !== 'errors' || parseStatus(statusText.value) !== undefined) return true
  statusError.value = t('usage.filter.statusInvalid')
  return false
}

function onSearch(): void {
  if (valid()) emit('search')
}
function apply(patch: Record<string, unknown>): void {
  if (valid()) emit('apply', patch)
}
function onReset(): void {
  statusText.value = ''
  statusError.value = ''
  emit('reset')
}

const range = computed(() => effectiveRange(props.filters.range))
const all = { value: '', label: t('usage.filter.all') }
const keyChoices = computed(() => [all, ...props.keyOptions.map((k) => ({ value: String(k.value), label: k.label }))])
const kindChoices = computed(() => [all, ...REQUEST_TYPES.map((k) => ({ value: k, label: t(`usage.kind.${k}`) }))])
const billingChoices = computed(() => [all, { value: '0', label: t('usage.billing.balance') }, { value: '1', label: t('usage.billing.subscription') }])
const categoryChoices = computed(() => [all, ...USAGE_ERROR_CATEGORIES.map((c) => ({ value: c, label: t(`usage.category.${c}`) }))])
</script>

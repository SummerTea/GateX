<template>
  <GxDataTable :columns="allColumns" :data="rows" :loading="loading" row-key="id">
    <template #cell-time="{ row }"><span class="tabular-nums">{{ formatDateTime(row.created_at) }}</span></template>
    <template #cell-member="{ row }">
      <div class="flex items-center gap-2">
        <div class="min-w-0">
          <p class="truncate text-fg">{{ memberLabel(row.member) }}</p>
          <p v-if="row.member?.display_name" class="truncate text-caption text-fg-muted">{{ row.member.email }}</p>
        </div>
        <GxTag v-if="row.member && row.member.status !== 'active' && te(`team.memberStatus.${row.member.status}`)" :tone="row.member.status === 'removed' ? 'danger' : 'warning'">{{ t(`team.memberStatus.${row.member.status}`) }}</GxTag>
      </div>
    </template>
    <template #cell-team="{ row }">{{ row.team?.name ?? '-' }}</template>
    <template #cell-user="{ row }">{{ row.user?.email ?? '-' }}</template>
    <template #cell-account="{ row }">{{ row.account?.name ?? '-' }}</template>
    <template #cell-model="{ row }"><span class="font-medium text-fg">{{ row.model }}</span></template>
    <template #cell-key="{ row }">{{ keyLabel(row) }}</template>
    <template #cell-kind="{ row }">{{ kindLabel(row) }}</template>
    <template #cell-billing="{ row }">{{ billingLabel(row) }}</template>
    <template #cell-input="{ row }"><span class="tabular-nums">{{ formatNumber(row.input_tokens) }}</span></template>
    <template #cell-output="{ row }"><span class="tabular-nums">{{ formatNumber(row.output_tokens) }}</span></template>
    <template #cell-cache="{ row }"><span class="tabular-nums">{{ formatNumber(row.cache_creation_tokens + row.cache_read_tokens) }}</span></template>
    <template #cell-cost="{ row }"><span class="tabular-nums">{{ rowCost(row.actual_cost) }}</span></template>
    <template #cell-duration="{ row }"><span class="tabular-nums">{{ durationLabel(row.duration_ms) }}</span></template>
    <template #cell-actions="{ row }">
      <GxButton size="sm" variant="link" data-test="usage-detail" @click="emit('detail', row)">{{ t('usage.detail') }}</GxButton>
    </template>
    <template #empty><slot name="empty" /></template>
  </GxDataTable>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { UsageRecord } from '@/api/usageRecords'
import { GxButton, GxDataTable, GxTag, type Column } from '@/components/base'
import { formatDateTime, formatNumber } from '@/components/house'
import { billingLabel, durationLabel, keyLabel, kindLabel, memberLabel, rowCost } from './usageLabels'
import type { UsageExtraColumn } from './usageSource'

/**
 * The call table, independent of where the rows come from. A team or platform list adds whose call it was
 * (`columns`: member / team / user / account), placed right after the time.
 */
const props = defineProps<{ rows: UsageRecord[]; loading?: boolean; columns?: UsageExtraColumn[] }>()
const emit = defineEmits<{ (e: 'detail', row: UsageRecord): void }>()
const { t, te } = useI18n()

const allColumns = computed<Column[]>(() => [
  { key: 'time', label: t('usage.col.time') },
  ...(props.columns ?? []).map((c) => ({ key: c, label: t(`usage.col.${c}`) })),
  { key: 'model', label: t('usage.col.model') },
  { key: 'key', label: t('usage.col.key') },
  { key: 'kind', label: t('usage.col.kind') },
  { key: 'billing', label: t('usage.col.billing') },
  { key: 'input', label: `${t('usage.col.input')} Token`, class: 'text-right' },
  { key: 'output', label: `${t('usage.col.output')} Token`, class: 'text-right' },
  { key: 'cache', label: `${t('usage.col.cache')} Token`, class: 'text-right' },
  { key: 'cost', label: t('usage.col.cost'), class: 'text-right' },
  { key: 'duration', label: t('usage.col.duration'), class: 'text-right' },
  { key: 'actions', label: t('usage.col.actions'), class: 'w-[72px] min-w-[72px] text-right' }
])
</script>

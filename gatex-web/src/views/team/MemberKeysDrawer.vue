<template>
  <GxDrawer :show="show" :title="t('team.keys.title', { name: label })" size="lg" @close="emit('close')">
    <div class="space-y-3 p-4">
      <GxDataTable :columns="columns" :data="rows" :loading="loading && rows.length === 0" row-key="id">
        <template #cell-masked_key="{ row }"><code class="font-mono text-body">{{ row.masked_key }}</code></template>
        <template #cell-status="{ row }"><GxStatusBadge :status="row.status === 'active' ? 'active' : row.status === 'inactive' ? 'inactive' : 'warning'" :label="t(`keys.status.${row.status}`)" /></template>
        <template #cell-usage="{ row }"><span class="tabular-nums">{{ row.quota > 0 ? formatMoney(row.quota_used) : t('keys.notCounted') }} / {{ row.quota > 0 ? formatMoney(row.quota) : t('keys.unlimited') }}</span></template>
        <template #cell-last_used_at="{ row }">{{ row.last_used_at ? formatDateTime(row.last_used_at) : t('keys.neverUsed') }}</template>
        <template #cell-expires_at="{ row }">{{ row.expires_at ? formatDay(row.expires_at) : t('keys.neverExpires') }}</template>
        <template #empty>
          <TableEmpty :error="error" :title="t('team.keys.empty')" @retry="load" />
        </template>
      </GxDataTable>
      <GxPagination v-if="total > 0" :total="total" :page="page" :page-size="pageSize" :show-page-size-selector="false" @update:page="(p) => ((page = p), load())" />
    </div>
  </GxDrawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { memberKeys } from '@/api/team'
import { errorMessage } from '@/api/errors'
import type { MemberKey } from '@/api/types'
import { GxDataTable, GxDrawer, GxPagination, GxStatusBadge, type Column } from '@/components/base'
import { formatDateTime, formatDay, formatMoney, TableEmpty } from '@/components/house'

const props = defineProps<{ show: boolean; memberId: number | null; label: string }>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t } = useI18n()

const rows = ref<MemberKey[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const loading = ref(false)
const error = ref<string | null>(null)
let seq = 0

const columns = computed<Column[]>(() => [
  { key: 'name', label: t('keys.col.name') },
  { key: 'masked_key', label: t('keys.col.key') },
  { key: 'status', label: t('keys.col.status') },
  { key: 'usage', label: t('keys.col.usage') },
  { key: 'last_used_at', label: t('keys.col.lastUsedAt') },
  { key: 'expires_at', label: t('keys.col.expiresAt') }
])

async function load() {
  if (props.memberId === null) return
  const id = ++seq
  loading.value = true
  error.value = null
  try {
    const res = await memberKeys(props.memberId, { page: page.value, page_size: pageSize })
    if (id !== seq) return
    rows.value = res.items
    total.value = res.total
  } catch (e) {
    if (id !== seq) return
    rows.value = []
    total.value = 0
    error.value = errorMessage(e)
  } finally {
    if (id === seq) loading.value = false
  }
}

watch(
  () => props.show,
  (open) => {
    if (!open) return
    rows.value = []
    total.value = 0
    page.value = 1
    void load()
  },
  { immediate: true }
)
</script>

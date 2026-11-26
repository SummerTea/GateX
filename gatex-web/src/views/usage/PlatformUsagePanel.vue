<template>
  <UsageRecordsPanel :source="source" :fields="platformUsageFields">
    <template #filters="{ list }">
      <PlatformUsageFilterBar :filters="list.filters" :applied="list.applied.value" @search="list.search" @reset="list.reset()" @draft="(p) => Object.assign(list.filters, p)" />
    </template>
    <template #toolbar>
      <ColumnSettingsMenu :api="columns" />
    </template>
    <template #table="{ list, loading, openDetail, empty }">
      <PlatformRecordsTable
        :rows="list.items.value"
        :loading="loading"
        :api="columns"
        :order="list.sort.value.order"
        @sort="(o) => list.setSort('created_at', o)"
        @detail="openDetail"
      >
        <template #empty><component :is="empty" /></template>
      </PlatformRecordsTable>
    </template>
  </UsageRecordsPanel>
</template>

<script setup lang="ts">
import ColumnSettingsMenu from './ColumnSettingsMenu.vue'
import PlatformRecordsTable from './PlatformRecordsTable.vue'
import PlatformUsageFilterBar from './PlatformUsageFilterBar.vue'
import UsageRecordsPanel from './UsageRecordsPanel.vue'
import { PLATFORM_COLUMNS_STORAGE_KEY, useColumnSettings } from './platformColumns'
import { platformUsageFields } from './usageFilters'
import { platformUsageSource } from './usageSource'

/** 调用明细 of the whole platform (platform administrator): GateX's platform records, AIStack's layout. */
const source = platformUsageSource()
const columns = useColumnSettings(PLATFORM_COLUMNS_STORAGE_KEY)
</script>

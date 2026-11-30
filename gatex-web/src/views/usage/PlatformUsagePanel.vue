<template>
  <UsageRecordsPanel :source="source" :fields="platformUsageFields">
    <template #filters="{ list, exportAction }">
      <PlatformUsageFilterBar :filters="list.filters" :applied="list.applied.value" @search="list.search" @reset="list.reset()" @draft="(p) => Object.assign(list.filters, p)">
        <template #extra><component :is="exportAction" /></template>
      </PlatformUsageFilterBar>
    </template>
  </UsageRecordsPanel>
</template>

<script setup lang="ts">
import PlatformUsageFilterBar from './PlatformUsageFilterBar.vue'
import UsageRecordsPanel from './UsageRecordsPanel.vue'
import { platformUsageFields } from './usageFilters'
import { platformUsageSource } from './usageSource'

/** 调用明细 of the whole platform (platform administrator): GateX's platform records, AIStack's layout. */
const source = platformUsageSource()
</script>

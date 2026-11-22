<template>
  <UsageRecordsPanel :source="source" :fields="platformUsageFields">
    <template #filters="{ list }">
      <PlatformUsageFilterBar :filters="list.filters" @search="list.search" @reset="list.reset()" @apply="(p) => list.apply(p)" @draft="(p) => Object.assign(list.filters, p)" />
    </template>
  </UsageRecordsPanel>
</template>

<script setup lang="ts">
import PlatformUsageFilterBar from './PlatformUsageFilterBar.vue'
import UsageRecordsPanel from './UsageRecordsPanel.vue'
import { platformUsageFields } from './usageFilters'
import { platformUsageSource } from './usageSource'

/** 调用明细 of the whole platform (platform administrator): upstream's admin usage log. */
const source = platformUsageSource()
</script>

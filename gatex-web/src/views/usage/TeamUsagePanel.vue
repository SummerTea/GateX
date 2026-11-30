<template>
  <UsageRecordsPanel :source="source" :fields="teamUsageFields" :reset-keep="['team']">
    <template #filters="{ list, exportAction }">
      <TeamUsageFilterBar
        :filters="list.filters"
        :teams="scope.teams.value"
        :own-team-id="ownTeamId"
        @search="list.search"
        @reset="list.reset(['team'])"
        @apply="(p) => list.apply(p)"
        @draft="(p) => Object.assign(list.filters, p)"
      >
        <template #extra><component :is="exportAction" /></template>
      </TeamUsageFilterBar>
    </template>
  </UsageRecordsPanel>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useTeamScope } from '@/composables/useTeamScope'
import { useSessionStore } from '@/stores/session'
import TeamUsageFilterBar from './TeamUsageFilterBar.vue'
import UsageRecordsPanel from './UsageRecordsPanel.vue'
import { teamUsageFields } from './usageFilters'
import { teamUsageSource } from './usageSource'

/** 调用明细 of a team (team administrators; the platform administrator at any team). */
const session = useSessionStore()
const scope = useTeamScope()
const ownTeamId = computed(() => session.member?.team.id ?? 0)
const source = teamUsageSource(() => ownTeamId.value)
</script>

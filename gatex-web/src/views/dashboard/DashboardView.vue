<template>
  <DashboardBody v-if="ready" />
</template>

<script setup lang="ts">
import DashboardBody from './DashboardBody.vue'
import { useServerZone } from './useServerZone'

/** 工作台: the page, started once the server's zone is known (its days are the server's days). */
const { ready } = useServerZone()
</script>

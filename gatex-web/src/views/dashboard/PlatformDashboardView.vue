<template>
  <PlatformDashboardBody v-if="ready" />
</template>

<script setup lang="ts">
import PlatformDashboardBody from './PlatformDashboardBody.vue'
import { useServerZone } from './useServerZone'

/** 仪表盘 · 全平台: the page, started once the server's zone is known (the window and the buckets are in it). */
const { ready } = useServerZone()
</script>

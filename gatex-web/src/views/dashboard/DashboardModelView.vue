<template>
  <DashboardModelBody v-if="ready" />
</template>

<script setup lang="ts">
import DashboardModelBody from './DashboardModelBody.vue'
import { useServerZone } from './useServerZone'

/** 模型详情: the page, started once the server's zone is known. */
const { ready } = useServerZone()
</script>

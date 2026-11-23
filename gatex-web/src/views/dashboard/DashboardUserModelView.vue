<template>
  <DashboardUserModelBody v-if="ready" />
</template>

<script setup lang="ts">
import DashboardUserModelBody from './DashboardUserModelBody.vue'
import { useServerZone } from './useServerZone'

/** 用户 × 模型: the page, started once the server's zone is known. */
const { ready } = useServerZone()
</script>

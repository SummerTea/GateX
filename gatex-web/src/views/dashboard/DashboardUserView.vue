<template>
  <DashboardUserBody v-if="ready" />
</template>

<script setup lang="ts">
import DashboardUserBody from './DashboardUserBody.vue'
import { useServerZone } from './useServerZone'

/** 用户详情: the page, started once the server's zone is known. */
const { ready } = useServerZone()
</script>

<template>
  <!-- AIStack (admin)/layout: grey sidebar, white content column; the layout gives the scroll box, the page its gutter. -->
  <div class="flex h-dvh overflow-hidden bg-surface text-fg">
    <div v-if="menuOpen" class="fixed inset-0 z-20 bg-ink-900/40 md:hidden" @click="menuOpen = false"></div>
    <AppSidebar :open="menuOpen" />
    <div class="flex min-w-0 flex-1 flex-col overflow-hidden bg-surface">
      <TopBar @toggle-menu="menuOpen = !menuOpen" />
      <main class="min-h-0 flex-1 overflow-auto"><slot /></main>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { recheckCurrentRoute } from '@/router/guards'
import { useSessionStore } from '@/stores/session'
import AppSidebar from './AppSidebar.vue'
import TopBar from './TopBar.vue'

const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const menuOpen = ref(false)

// Off-canvas sidebar (< 768px) closes on navigation.
watch(() => route.fullPath, () => (menuOpen.value = false))

// Role or identity changed in place (poll / cross-tab): re-evaluate guards for the current route.
watch(
  () => [session.roles.join(','), session.hasMember],
  () => recheckCurrentRoute(router)
)

onMounted(() => {
  void session.refreshProfile()
  void session.refreshTeamContext()
  session.startUserPolling()
})
onBeforeUnmount(() => session.stopUserPolling())
</script>

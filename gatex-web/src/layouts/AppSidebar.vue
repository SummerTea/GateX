<template>
  <aside
    :class="[
      'fixed inset-y-0 left-0 z-30 flex w-sidebar shrink-0 flex-col border-r border-border bg-surface transition-transform md:static md:translate-x-0',
      open ? 'translate-x-0' : '-translate-x-full max-md:invisible'
    ]"
  >
    <div class="flex h-logo shrink-0 items-center gap-2 border-b border-border px-4">
      <img src="/logo.svg" alt="" class="h-6 w-6" />
      <span class="text-emphasis font-medium">GateX</span>
    </div>
    <div class="shrink-0 border-b border-border p-3"><TeamSwitcher /></div>
    <nav class="min-h-0 flex-1 overflow-y-auto px-2 py-2">
      <template v-for="item in items" :key="item.key">
        <div v-if="item.children">
          <div class="px-2 pb-1 pt-4 text-caption text-fg-muted">{{ t(item.labelKey) }}</div>
          <SidebarLink v-for="child in item.children" :key="child.key" :item="child" />
        </div>
        <SidebarLink v-else :item="item" />
      </template>
    </nav>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { menu, visibleMenu } from '@/navigation/menu'
import { useSessionStore } from '@/stores/session'
import SidebarLink from './SidebarLink.vue'
import TeamSwitcher from './TeamSwitcher.vue'

defineProps<{ open?: boolean }>()

const { t } = useI18n()
const session = useSessionStore()
const items = computed(() => visibleMenu(menu, session.roles))
</script>

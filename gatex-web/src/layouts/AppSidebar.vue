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
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { menu, visibleMenu } from '@/navigation/menu'
import { useFeaturesStore } from '@/stores/features'
import { useSessionStore } from '@/stores/session'
import SidebarLink from './SidebarLink.vue'
import TeamSwitcher from './TeamSwitcher.vue'

defineProps<{ open?: boolean }>()

const { t } = useI18n()
const session = useSessionStore()
const features = useFeaturesStore()
const items = computed(() => visibleMenu(menu, session.roles, features.flags))

// The public settings for everyone (the 错误请求 tab follows one of them), the admin settings for the
// platform administrator only. Asked again on a navigation while a read is still missing (the store
// spaces the retries out); once read, this sends nothing.
const route = useRoute()
watch(
  () => [route.path, session.isPlatformAdmin] as const,
  () => void features.ensure({ admin: session.isPlatformAdmin }),
  { immediate: true }
)
</script>

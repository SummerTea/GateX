<template>
  <aside
    :class="[
      'fixed inset-y-0 left-0 z-30 flex w-sidebar shrink-0 flex-col border-r border-border bg-surface transition-[transform,width] duration-150 md:static md:translate-x-0',
      collapsed && 'md:w-sidebar-rail',
      open ? 'translate-x-0' : '-translate-x-full max-md:invisible'
    ]"
    :data-collapsed="collapsed ? 'true' : 'false'"
  >
    <!-- Same height token as the top bar: the two bottom borders are one line. Collapsed (wide screens): the icon and the expand button only. -->
    <div :class="['flex h-topbar shrink-0 items-center gap-2 border-b border-border px-4', collapsed && 'md:gap-0 md:px-2']" data-test="sidebar-logo">
      <img src="/logo.svg" alt="" class="h-6 w-6 shrink-0" />
      <span :class="['min-w-0 flex-1 truncate text-emphasis font-medium', collapsed && 'md:hidden']">GateX</span>
      <button
        type="button"
        :class="['flex h-6 w-6 shrink-0 items-center justify-center rounded text-icon transition-colors hover:bg-canvas-hover max-md:hidden', collapsed && 'md:ml-auto']"
        :aria-label="collapsed ? t('shell.expandSidebar') : t('shell.collapseSidebar')"
        :aria-expanded="!collapsed"
        data-test="sidebar-toggle"
        @click="toggle"
      >
        <GxIcon :name="collapsed ? 'chevronRight' : 'chevronLeft'" size="14px" />
      </button>
    </div>
    <nav class="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 py-2">
      <template v-for="item in items" :key="item.key">
        <div v-if="item.children">
          <div :class="['px-2 pb-1 pt-4 text-caption text-fg-muted', collapsed && 'md:hidden']">{{ t(item.labelKey) }}</div>
          <SidebarLink v-for="child in item.children" :key="child.key" :item="child" :collapsed="collapsed" />
        </div>
        <SidebarLink v-else :item="item" :collapsed="collapsed" />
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
import { GxIcon } from '@/components/icons'
import { useSidebarCollapsed } from './sidebarState'
import SidebarLink from './SidebarLink.vue'

defineProps<{ open?: boolean }>()

const { t } = useI18n()
const { collapsed, toggle } = useSidebarCollapsed()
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

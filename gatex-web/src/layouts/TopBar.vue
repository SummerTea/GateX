<template>
  <header class="sticky top-0 z-10 flex h-topbar shrink-0 items-center justify-between border-b border-border bg-surface px-5">
    <div class="flex min-w-0 items-center gap-2">
      <button
        type="button"
        class="flex h-ctl w-ctl shrink-0 items-center justify-center rounded text-icon transition-colors hover:bg-canvas-hover md:hidden"
        :aria-label="t('shell.openMenu')"
        @click="emit('toggle-menu')"
      >
        <GxIcon name="menu" size="18px" />
      </button>
      <h1 class="truncate text-emphasis font-medium text-fg">{{ title }}</h1>
    </div>
    <div class="flex min-w-0 shrink items-center gap-1">
      <AnnouncementBell />
      <UserMenu />
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { GxIcon } from '@/components/icons'
import AnnouncementBell from './AnnouncementBell.vue'
import UserMenu from './UserMenu.vue'

const emit = defineEmits<{ (e: 'toggle-menu'): void }>()

const { t } = useI18n()
const route = useRoute()

const title = computed(() => (route.meta.titleKey ? t(route.meta.titleKey) : ''))
</script>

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
    <GxDropdown align="right" :items="userItems" @select="onSelect">
      <template #trigger>
        <button type="button" class="flex h-ctl items-center gap-1.5 rounded px-2 text-body text-fg transition-colors hover:bg-canvas-hover">
          <GxIcon name="user" size="16px" class="text-icon" />
          <span class="max-w-[160px] truncate max-sm:hidden">{{ session.displayName }}</span>
          <GxIcon name="chevronDown" size="14px" class="text-icon" />
        </button>
      </template>
    </GxDropdown>
  </header>
  <GxModal :show="showPassword" :title="t('auth.changePassword')" size="sm" @close="showPassword = false">
    <ChangePasswordForm @done="showPassword = false" />
  </GxModal>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { GxDropdown, GxModal } from '@/components/base'
import type { DropdownItem } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { useSessionStore } from '@/stores/session'
import ChangePasswordForm from '@/views/auth/ChangePasswordForm.vue'

const emit = defineEmits<{ (e: 'toggle-menu'): void }>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const session = useSessionStore()
const showPassword = ref(false)

const title = computed(() => (route.meta.titleKey ? t(route.meta.titleKey) : ''))
const userItems = computed<DropdownItem[]>(() => [
  { key: 'password', label: t('auth.changePassword') },
  { key: 'logout', label: t('auth.logout'), danger: true }
])

async function onSelect(key: string): Promise<void> {
  if (key === 'password') {
    showPassword.value = true
  } else if (key === 'logout') {
    await session.logout()
    await router.replace({ name: 'login' })
  }
}
</script>

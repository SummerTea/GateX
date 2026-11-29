<template>
  <RouterLink v-if="item.to" v-slot="{ href, navigate, isActive }" :to="item.to" custom>
    <a
      :href="href"
      :class="['nav-link', (isActive || extraActive) && 'nav-link-active', collapsed && rail]"
      :aria-current="isActive || extraActive ? 'page' : undefined"
      :title="collapsed ? label : undefined"
      :aria-label="collapsed ? label : undefined"
      @click="navigate"
    >
      <span class="nav-link-icon flex shrink-0 text-base"><GxIcon :name="item.icon" /></span>
      <span :class="['min-w-0 flex-1 truncate', collapsed && 'md:hidden']">{{ label }}</span>
    </a>
  </RouterLink>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { GxIcon } from '@/components/icons'
import type { MenuItem } from '@/navigation/menu'

/**
 * A menu entry, styled as AIStack's `.nav-link`: 32px row, a grey hover, the current page on the same grey with a
 * medium weight (no colour change). Collapsed (the icon rail of a wide screen): the icon only, the name as the
 * tooltip (title) and the accessible name.
 */
const props = defineProps<{ item: MenuItem; collapsed?: boolean }>()

const { t } = useI18n()
const route = useRoute()
const label = computed(() => t(props.item.labelKey))
const rail = 'md:justify-center md:gap-0 md:px-0'
const extraActive = computed(() => !!props.item.activeFor?.some((p) => route.path === p || route.path.startsWith(`${p}/`)))
</script>

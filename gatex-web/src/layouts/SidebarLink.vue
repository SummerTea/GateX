<template>
  <RouterLink v-if="item.to" v-slot="{ href, navigate, isActive }" :to="item.to" custom>
    <a
      :href="href"
      :class="[base, isActive || extraActive ? 'bg-brand-50 text-brand-600' : idle, collapsed && rail]"
      :title="collapsed ? label : undefined"
      :aria-label="collapsed ? label : undefined"
      @click="navigate"
    >
      <GxIcon :name="item.icon" size="16px" />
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
 * A menu entry. Collapsed (the icon rail of a wide screen): the icon only, the name as the tooltip (title) and the
 * accessible name.
 */
const props = defineProps<{ item: MenuItem; collapsed?: boolean }>()

const { t } = useI18n()
const route = useRoute()
const label = computed(() => t(props.item.labelKey))
const base = 'flex h-ctl items-center gap-2 rounded px-2 text-body transition-colors'
const rail = 'md:justify-center md:gap-0'
const idle = 'text-fg hover:bg-canvas-hover'
const extraActive = computed(() => !!props.item.activeFor?.some((p) => route.path === p || route.path.startsWith(`${p}/`)))
</script>

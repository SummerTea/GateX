<template>
  <a
    v-if="item.href"
    :href="item.href"
    :class="[base, idle]"
  >
    <GxIcon :name="item.icon" size="16px" />
    <span class="min-w-0 flex-1 truncate">{{ t(item.labelKey) }}</span>
  </a>
  <RouterLink v-else-if="item.to" v-slot="{ href, navigate, isActive }" :to="item.to" custom>
    <a :href="href" :class="[base, isActive ? 'bg-brand-50 text-brand-600' : idle]" @click="navigate">
      <GxIcon :name="item.icon" size="16px" />
      <span class="min-w-0 flex-1 truncate">{{ t(item.labelKey) }}</span>
    </a>
  </RouterLink>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { GxIcon } from '@/components/icons'
import type { MenuItem } from '@/navigation/menu'

defineProps<{ item: MenuItem }>()

const { t } = useI18n()
const base = 'flex h-ctl items-center gap-2 rounded px-2 text-body transition-colors'
const idle = 'text-fg hover:bg-canvas-hover'
</script>

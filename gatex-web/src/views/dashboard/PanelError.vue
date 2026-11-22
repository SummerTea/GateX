<template>
  <div class="flex flex-wrap items-center justify-between gap-3 rounded border border-border bg-canvas px-3 py-4 text-body">
    <span class="text-fg">{{ message }}</span>
    <GxButton size="sm" @click="emit('retry')">{{ t('house.list.retry') }}</GxButton>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { GxButton } from '@/components/base'

/** A panel of a dashboard that could not load: its message and its own retry (the rest of the page stays). */
defineProps<{ message: string }>()
const emit = defineEmits<{ (e: 'retry'): void }>()
const { t } = useI18n()
</script>

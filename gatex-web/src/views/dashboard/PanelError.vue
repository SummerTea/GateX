<template>
  <GxAlert type="error">
    <span class="text-fg">{{ message }}</span>
    <template #action><GxButton size="sm" @click="emit('retry')">{{ t('house.list.retry') }}</GxButton></template>
  </GxAlert>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { GxAlert, GxButton } from '@/components/base'

/** A panel of a dashboard that could not load: its message and its own retry (the rest of the page stays). */
defineProps<{ message: string }>()
const emit = defineEmits<{ (e: 'retry'): void }>()
const { t } = useI18n()
</script>

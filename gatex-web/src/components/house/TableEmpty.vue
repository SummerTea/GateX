<template>
  <GxEmptyState
    v-if="error"
    :icon="warningIcon"
    :title="t('house.list.loadFailed')"
    :description="error"
    :action-text="t('house.list.retry')"
    :action-icon="false"
    data-test="list-error"
    @action="emit('retry')"
  />
  <GxEmptyState
    v-else-if="filtered"
    :title="t('house.list.noResults')"
    :description="t('house.list.noResultsDesc')"
    :action-text="t('house.filter.reset')"
    :action-icon="false"
    data-test="list-no-results"
    @action="emit('reset')"
  />
  <GxEmptyState
    v-else
    :title="title"
    :description="description"
    :action-text="actionText"
    data-test="list-empty"
    @action="emit('action')"
  />
</template>

<script setup lang="ts">
import { h } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxEmptyState } from '@/components/base'
import { GxIcon } from '@/components/icons'

defineProps<{
  /** Request failed: shows the message and a retry button. */
  error?: string | null
  /** Filters are applied: shows the "no results" variant. */
  filtered?: boolean
  title?: string
  description?: string
  /** Primary action of the pristine empty list (usually 新建). */
  actionText?: string
}>()
const emit = defineEmits<{ (e: 'retry'): void; (e: 'reset'): void; (e: 'action'): void }>()
const { t } = useI18n()
const warningIcon = () => h(GxIcon, { name: 'exclamationTriangle', size: '24px' })
</script>

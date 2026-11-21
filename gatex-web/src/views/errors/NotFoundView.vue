<template>
  <GxEmptyState
    :title="t('errors.notFoundTitle')"
    :description="t('errors.notFoundDesc')"
    :action-text="t('errors.backHome')"
    :action-to="{ name: 'dashboard' }"
    :action-icon="false"
  />
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { GxEmptyState } from '@/components/base'

const { t } = useI18n()
</script>

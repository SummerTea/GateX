<template>
  <GxEmptyState :title="t('errors.underConstruction')" :description="t('errors.underConstructionDesc')" />
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { GxEmptyState } from '@/components/base'

const { t } = useI18n()
</script>

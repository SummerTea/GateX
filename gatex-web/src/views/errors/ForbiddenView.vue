<template>
  <GxEmptyState
    :title="t('errors.forbiddenTitle')"
    :description="fromConsole ? t('errors.forbiddenFromConsole') : t('errors.forbiddenDesc')"
    :action-text="t('errors.backHome')"
    :action-to="{ name: 'dashboard' }"
    :action-icon="false"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { GxEmptyState } from '@/components/base'

const { t } = useI18n()
const route = useRoute()
const fromConsole = computed(() => route.query.from === 'console')
</script>

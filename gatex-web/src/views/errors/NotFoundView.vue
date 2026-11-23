<template>
  <GxEmptyState
    :title="t('errors.notFoundTitle')"
    :description="t('errors.notFoundDesc')"
    :action-text="t('errors.backHome')"
    :action-to="home"
    :action-icon="false"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxEmptyState } from '@/components/base'
import { dashboardHome } from '@/navigation/home'
import { useSessionStore } from '@/stores/session'

const { t } = useI18n()
const session = useSessionStore()
// The dashboard view of the role (全平台 / 团队 / 我的); without a session, 我的 as before.
const home = computed(() => dashboardHome(session.roles))
</script>

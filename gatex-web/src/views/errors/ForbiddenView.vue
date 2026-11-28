<template>
  <ErrorPage
    icon="lock"
    :title="t('errors.forbiddenTitle')"
    :description="fromConsole ? t('errors.forbiddenFromConsole') : t('errors.forbiddenDesc')"
    :action-text="t('errors.backHome')"
    :action-to="home"
    test-id="forbidden"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { dashboardHome } from '@/navigation/home'
import { useSessionStore } from '@/stores/session'
import ErrorPage from './ErrorPage.vue'

const { t } = useI18n()
const route = useRoute()
const session = useSessionStore()
// The dashboard view of the role (全平台 / 团队 / 我的); without a session, 我的 as before.
const home = computed(() => dashboardHome(session.roles))
const fromConsole = computed(() => route.query.from === 'console')
</script>

<template>
  <form class="space-y-3" @submit.prevent="submit">
    <h2 class="text-emphasis font-medium text-fg">{{ t('auth.loginTitle') }}</h2>
    <GxInput v-model="email" type="email" :label="t('auth.email')" autocomplete="username" required />
    <GxInput
      v-model="password"
      type="password"
      :label="t('auth.password')"
      autocomplete="current-password"
      required
      :error="error"
    />
    <GxButton type="submit" variant="primary" class="w-full" :loading="loading">{{ t('auth.login') }}</GxButton>
  </form>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { GxButton, GxInput } from '@/components/base'
import { enterApp, goToRedirect } from '@/session/enter'
import { useSessionStore } from '@/stores/session'

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const session = useSessionStore()

const email = ref('')
const password = ref('')
const error = ref('')
const loading = ref(false)

onMounted(() => {
  if (session.isAuthenticated && session.hasMember) {
    const r = route.query.redirect
    void goToRedirect(router, Array.isArray(r) ? r[0] : r)
  }
})

async function submit(): Promise<void> {
  error.value = ''
  loading.value = true
  try {
    await session.login(email.value.trim(), password.value)
    await enterApp(router)
  } catch (e) {
    error.value = (e as { message?: string }).message || t('auth.loginFailed')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <form class="space-y-3" @submit.prevent="submit">
    <GxInput
      v-model="oldPassword"
      name="current-password"
      type="password"
      :label="t('auth.oldPassword')"
      autocomplete="current-password"
      required
    />
    <GxInput
      v-model="newPassword"
      name="new-password"
      type="password"
      :label="t('auth.newPassword')"
      autocomplete="new-password"
      required
    />
    <GxInput
      v-model="confirm"
      name="confirm-password"
      type="password"
      :label="t('auth.confirmPassword')"
      autocomplete="new-password"
      required
      :error="error"
    />
    <GxButton type="submit" variant="primary" class="w-full" :loading="loading">{{ t('auth.confirm') }}</GxButton>
  </form>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { GxButton, GxInput, useToast } from '@/components/base'
import { useSessionStore } from '@/stores/session'

const emit = defineEmits<{ (e: 'done'): void }>()

const { t } = useI18n()
const toast = useToast()
const session = useSessionStore()

const oldPassword = ref('')
const newPassword = ref('')
const confirm = ref('')
const error = ref('')
const loading = ref(false)

async function submit(): Promise<void> {
  error.value = ''
  if (newPassword.value.length < 8 || newPassword.value.length > 72) {
    error.value = t('auth.passwordTooShort')
    return
  }
  if (newPassword.value !== confirm.value) {
    error.value = t('auth.passwordMismatch')
    return
  }
  if (newPassword.value === oldPassword.value) {
    error.value = t('apiError.PASSWORD_UNCHANGED')
    return
  }
  loading.value = true
  try {
    await session.changePassword(oldPassword.value, newPassword.value)
    toast.success(t('auth.passwordChanged'))
    emit('done')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    loading.value = false
  }
}
</script>

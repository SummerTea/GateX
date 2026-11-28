<template>
  <form @submit.prevent="submit">
    <div class="grid grid-cols-1 gap-x-6 md:grid-cols-2 xl:grid-cols-3">
      <GxInput
        v-model="oldPassword"
        class="gx-form-item"
        name="current-password"
        type="password"
        :label="t('auth.oldPassword')"
        autocomplete="current-password"
        required
      />
      <GxInput
        v-model="newPassword"
        class="gx-form-item"
        name="new-password"
        type="password"
        :label="t('auth.newPassword')"
        autocomplete="new-password"
        required
      />
      <GxInput
        v-model="confirm"
        class="gx-form-item"
        name="confirm-password"
        type="password"
        :label="t('auth.confirmPassword')"
        autocomplete="new-password"
        required
        :error="error"
      />
      <!-- in the grid, so every field above keeps antd's 24px item margin before the divider -->
      <div class="col-span-full flex justify-end border-t border-border pt-4">
        <GxButton type="submit" variant="primary" :loading="loading">{{ t('auth.confirm') }}</GxButton>
      </div>
    </div>
  </form>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { GxButton, GxInput, useToast } from '@/components/base'
import { useSessionStore } from '@/stores/session'

/**
 * 修改密码 on 个人资料: views/auth/ChangePasswordForm.vue (the sign-in page's narrow form with a full-width button) laid
 * out as a card of AIStack's settings template: the fields in a grid, the action at the bottom right after a divider.
 * Same fields, rules and request as there; keep the two in step.
 */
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

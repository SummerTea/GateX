<template>
  <GxModal :show="show" :title="t('platform.users.createTitle')" size="md" @close="emit('close')">
    <form id="user-create-form" novalidate @submit.prevent="submit">
      <GxInput id="user-create-email" v-model="form.email" class="gx-form-item" type="email" :label="t('team.members.email')" :error="errors.email" required maxlength="254" autocomplete="off" />
      <GxInput id="user-create-name" v-model="form.name" class="gx-form-item" :label="t('team.members.name')" maxlength="100" autocomplete="off" />
      <p class="text-body text-fg-muted" data-test="user-create-note">{{ t('platform.users.createNote') }}</p>
      <p v-if="errors.form" class="gx-form-error" data-test="user-create-error">{{ errors.form }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="emit('close')">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="user-create-form" variant="primary" :loading="submitting" data-test="user-create-save">{{ t('platform.users.create') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createUser } from '@/api/admin'
import { errorMessage } from '@/api/errors'
import type { PersonInfo } from '@/api/types'
import { GxButton, GxInput, GxModal } from '@/components/base'

/**
 * 新建用户 (platform administrator): a person without any team. The person cannot sign in until added to a
 * team; the temporary password is handed to the page once (`created`), which shows it in the one-time dialog.
 */
const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'created', res: { person: PersonInfo; temp_password: string }): void }>()
const { t } = useI18n()

const form = reactive({ email: '', name: '' })
const errors = reactive<{ email?: string; form?: string }>({})
const submitting = ref(false)

watch(
  () => props.show,
  (open) => {
    if (!open) return
    Object.assign(form, { email: '', name: '' })
    delete errors.email
    delete errors.form
  }
)

async function submit(): Promise<void> {
  if (submitting.value) return
  delete errors.email
  delete errors.form
  const email = form.email.trim()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    errors.email = t('platform.users.emailInvalid')
    return
  }
  submitting.value = true
  try {
    const name = form.name.trim()
    emit('created', await createUser({ email, ...(name ? { display_name: name } : {}) }))
  } catch (e) {
    errors.form = errorMessage(e)
  } finally {
    submitting.value = false
  }
}
</script>

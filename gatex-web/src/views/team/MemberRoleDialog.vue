<template>
  <GxModal :show="show" :title="t('team.role.title', { name: label })" size="sm" @close="requestClose">
    <form id="member-role-form" class="space-y-3" @submit.prevent="submit">
      <fieldset class="space-y-2" data-test="role-options">
        <label v-for="r in roles" :key="r" class="flex items-center gap-2 text-body text-fg">
          <input v-model="role" type="radio" :value="r" class="accent-brand-500" />{{ t(`role.${r}`) }}
        </label>
      </fieldset>
      <p v-if="error" class="text-caption text-danger-500" data-test="role-error">{{ error }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="member-role-form" variant="primary" :loading="submitting" :disabled="role === current" data-test="role-save">{{ t('team.form.save') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { setMemberRole } from '@/api/team'
import { errorMessage } from '@/api/errors'
import type { MemberRole } from '@/api/types'
import { GxButton, GxModal, useToast } from '@/components/base'

const props = defineProps<{ show: boolean; memberId: number | null; label: string; current: MemberRole }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved'): void }>()
const { t } = useI18n()
const toast = useToast()
const roles: MemberRole[] = ['team_member', 'team_admin']
const role = ref<MemberRole>('team_member')
const submitting = ref(false)
const error = ref('')

watch(
  () => props.show,
  (open) => {
    if (!open) return
    role.value = props.current
    error.value = ''
  },
  { immediate: true }
)

function requestClose() {
  if (!submitting.value) emit('close')
}

async function submit() {
  if (props.memberId === null || submitting.value || role.value === props.current) return
  submitting.value = true
  error.value = ''
  try {
    await setMemberRole(props.memberId, role.value)
    toast.success(t('team.toast.roleChanged'))
    emit('saved')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    submitting.value = false
  }
}
</script>

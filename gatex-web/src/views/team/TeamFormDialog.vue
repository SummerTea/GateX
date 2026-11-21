<template>
  <GxModal :show="show" :title="mode === 'create' ? t('team.form.createTitle') : t('team.form.renameTitle')" size="md" @close="emit('close')">
    <form id="team-form" class="space-y-4" novalidate @submit.prevent="submit">
      <div v-if="mode === 'create'">
        <label for="team-parent" class="mb-1 block text-body text-fg">{{ t('team.form.parent') }} <span class="text-danger-500">*</span></label>
        <TeamPicker id="team-parent" v-model="parentId" :teams="teams" :disabled-ids="disabledIds" :aria-label="t('team.form.parent')" :error="!!errors.parent" />
        <p v-if="errors.parent" class="mt-1 text-caption text-danger-500">{{ errors.parent }}</p>
      </div>
      <GxInput id="team-name" v-model="name" :label="t('team.form.name')" :error="errors.name" required maxlength="100" autocomplete="off" />
      <GxInput
        v-if="mode === 'create'"
        id="team-code"
        v-model="code"
        :label="t('team.form.code')"
        :hint="t('team.form.codeHint')"
        :error="errors.code"
        required
        maxlength="64"
        autocomplete="off"
      />
      <p v-if="errors.form" class="text-caption text-danger-500" data-test="team-form-error">{{ errors.form }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="emit('close')">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="team-form" variant="primary" :loading="submitting" data-test="team-form-save">{{ t('team.form.save') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createTeam, renameTeam } from '@/api/team'
import { errorKey, errorMessage } from '@/api/errors'
import type { TeamNode } from '@/api/types'
import { GxButton, GxInput, GxModal, useToast } from '@/components/base'
import { TeamPicker } from '@/components/house'

const props = defineProps<{
  show: boolean
  mode: 'create' | 'rename'
  /** Teams of the actor's scope. */
  teams: TeamNode[]
  /** create: the preselected parent; rename: the team. */
  target: TeamNode | null
}>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved'): void }>()

const { t } = useI18n()
const toast = useToast()

/** domain.ValidateNewTeamCode: lower-case letter first, then [a-z0-9_-], 2..64 characters. */
const CODE = /^[a-z][a-z0-9_-]{1,63}$/
const MAX_DEPTH = 8

/** A disabled team cannot get a child (409 GATEX_TEAM_DISABLED). */
const disabledIds = computed(() => props.teams.filter((x) => x.status !== 'active').map((x) => x.id))
const parentId = ref<number | null>(null)
const name = ref('')
const code = ref('')
const submitting = ref(false)
const errors = reactive<Record<string, string>>({})

watch(
  () => props.show,
  async (open) => {
    if (!open) return
    for (const k of Object.keys(errors)) delete errors[k]
    parentId.value = props.mode === 'create' ? props.target?.id ?? null : null
    name.value = props.mode === 'rename' ? props.target?.name ?? '' : ''
    code.value = ''
    await nextTick()
    setTimeout(() => document.getElementById(props.mode === 'create' ? 'team-parent' : 'team-name')?.focus(), 0)
  },
  { immediate: true }
)

function validate(): boolean {
  for (const k of Object.keys(errors)) delete errors[k]
  if (props.mode === 'create') {
    const parent = props.teams.find((x) => x.id === parentId.value)
    if (!parent) errors.parent = t('team.form.parentRequired')
    else if (parent.depth + 1 > MAX_DEPTH) errors.parent = t('team.form.depthExceeded', { max: MAX_DEPTH })
    if (!CODE.test(code.value.trim())) errors.code = t('team.form.codeInvalid')
  }
  const n = name.value.trim()
  if (!n) errors.name = t('team.form.nameRequired')
  else if (n.length > 100) errors.name = t('team.form.nameTooLong')
  return Object.keys(errors).length === 0
}

async function submit() {
  if (submitting.value || !validate()) return
  submitting.value = true
  try {
    if (props.mode === 'create') {
      await createTeam({ parent_id: parentId.value!, code: code.value.trim(), name: name.value.trim() })
      toast.success(t('team.toast.created'))
    } else {
      await renameTeam(props.target!.id, name.value.trim())
      toast.success(t('team.toast.renamed'))
    }
    emit('saved')
  } catch (e) {
    const key = errorKey(e)
    if (key === 'GATEX_INVALID_TEAM_CODE' || key === 'GATEX_RESERVED_TEAM_CODE' || key === 'GATEX_CONFLICT') errors.code = errorMessage(e)
    else if (key === 'GATEX_INVALID_NAME') errors.name = errorMessage(e)
    else errors.form = errorMessage(e)
  } finally {
    submitting.value = false
  }
}
</script>

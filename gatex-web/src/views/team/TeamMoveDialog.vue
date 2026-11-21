<template>
  <GxModal :show="show" :title="t('team.move.title', { name: team?.name ?? '' })" size="md" @close="emit('close')">
    <form id="team-move-form" class="space-y-3" novalidate @submit.prevent="submit">
      <div>
        <label for="team-move-parent" class="mb-1 block text-body text-fg">{{ t('team.move.newParent') }}</label>
        <TeamPicker id="team-move-parent" v-model="parentId" :teams="teams" :disabled-ids="blocked" :aria-label="t('team.move.newParent')" :error="!!error" />
      </div>
      <p v-if="error" class="text-caption text-danger-500" data-test="team-move-error">{{ error }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="emit('close')">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="team-move-form" variant="primary" :loading="submitting" :disabled="!canSubmit" data-test="team-move-save">
        {{ t('team.move.confirm') }}
      </GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { moveTeam } from '@/api/team'
import { errorMessage } from '@/api/errors'
import type { TeamNode } from '@/api/types'
import { GxButton, GxModal } from '@/components/base'
import { buildTeamTree, descendantIds, TeamPicker, useOutcome } from '@/components/house'

const props = defineProps<{ show: boolean; team: TeamNode | null; teams: TeamNode[] }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'moved'): void }>()
const { t } = useI18n()
const outcome = useOutcome()

const parentId = ref<number | null>(null)
const submitting = ref(false)
const error = ref('')

/** The team and its descendants (a team cannot move under itself) and its current parent (a no-op). */
const blocked = computed(() => (props.team ? [...descendantIds(buildTeamTree(props.teams), props.team.id), ...(props.team.parent_id ? [props.team.parent_id] : [])] : []))
const canSubmit = computed(() => parentId.value !== null && !blocked.value.includes(parentId.value))

watch(
  () => props.show,
  (open) => {
    if (!open) return
    parentId.value = null
    error.value = ''
  }
)

async function submit() {
  if (!props.team || !canSubmit.value || submitting.value) return
  const parent = props.teams.find((x) => x.id === parentId.value)!
  // The whole subtree moves: its deepest team must still fit the depth limit (domain.MaxTeamDepth = 8).
  const height = Math.max(...props.teams.filter((x) => x.path.startsWith(props.team!.path)).map((x) => x.depth)) - props.team.depth
  if (parent.depth + 1 + height > 8) {
    error.value = t('team.form.depthExceeded', { max: 8 })
    return
  }
  submitting.value = true
  error.value = ''
  try {
    const res = await moveTeam(props.team.id, parentId.value!)
    outcome.done(res, t('team.toast.moved'))
    emit('moved')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    submitting.value = false
  }
}
</script>

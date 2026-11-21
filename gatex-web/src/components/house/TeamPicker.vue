<template>
  <GxSelect
    :id="id"
    :model-value="modelValue"
    :options="options"
    :placeholder="placeholder ?? t('house.teamPicker.placeholder')"
    :aria-label="ariaLabel"
    :disabled="disabled"
    :error="error"
    searchable="auto"
    @update:model-value="onChange"
  >
    <!-- The option list is indented by level; the closed field shows the plain label. -->
    <template #selected="{ option }">{{ plain(option) }}</template>
  </GxSelect>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxSelect } from '@/components/base'
import { buildTeamTree, flattenTree, type TreeTeam } from './teamTree'

const props = defineProps<{
  /** Teams of the actor's scope (the API list); the tree is built from `parent_id`. */
  teams: TreeTeam[]
  modelValue: number | null
  /** Teams that cannot be picked (shown greyed), e.g. the moved team and its descendants. */
  disabledIds?: number[]
  placeholder?: string
  id?: string
  ariaLabel?: string
  disabled?: boolean
  error?: boolean
}>()

const emit = defineEmits<{ (e: 'update:modelValue', id: number | null): void }>()
const { t } = useI18n()

/** Depth-first, indented by tree level, with the code to tell same-named teams apart. */
const options = computed(() =>
  flattenTree(buildTeamTree(props.teams)).map(({ team, level }) => ({
    value: team.id,
    label: `${'　'.repeat(level)}${team.name}（${team.code}）`,
    disabled: props.disabledIds?.includes(team.id)
  }))
)

/** Closed-field text: the option's label without its indent, or the placeholder. */
function plain(option: unknown): string {
  const label = (option as { label?: string } | null | undefined)?.label
  return label ? label.trim() : props.placeholder ?? t('house.teamPicker.placeholder')
}

function onChange(v: string | number | boolean | null) {
  emit('update:modelValue', typeof v === 'number' ? v : null)
}
</script>

<template>
  <Page>
    <TeamTabs />
    <PageHeader>
      <template #actions>
        <GxButton variant="primary" :disabled="!scopeRoot" data-test="create-team" @click="openCreate(scopeRoot)">
          <template #icon><GxIcon name="plus" /></template>
          {{ t('team.teams.create') }}
        </GxButton>
      </template>
    </PageHeader>

    <RowActionsProvider>
      <div class="overflow-hidden rounded-lg border border-border bg-surface" data-focus-fallback tabindex="-1">
        <TreeTable :columns="columns" :rows="tree" :loading="scope.loading.value">
          <template #cell-name="{ row }">
            <span class="font-medium text-fg" data-test="team-name">{{ row.name }}</span>
          </template>
          <template #cell-code="{ row }"><code class="font-mono text-body text-fg-muted">{{ row.code }}</code></template>
          <template #cell-status="{ row }">
            <GxStatusBadge :status="row.status === 'active' ? 'active' : 'inactive'" :label="t(`team.teamStatus.${row.status}`)" />
          </template>
          <template #cell-members="{ row }">
            <span class="tabular-nums" data-test="team-members">{{ row.member_count }}</span>
          </template>
          <template #cell-actions="{ row }">
            <RowActions :inline="{ key: 'create', label: t('team.teams.createChild'), icon: 'add', disabled: row.status !== 'active', title: row.status !== 'active' ? t('team.teams.disabledParent') : undefined }" :items="menuItems(row)" :handler="(k) => onAction(k, row)" />
          </template>
          <template #empty>
            <TableEmpty :error="scope.error.value" :title="t('team.teams.empty')" @retry="scope.reload" />
          </template>
        </TreeTable>
      </div>
    </RowActionsProvider>

    <TeamFormDialog :show="form.open" :mode="form.mode" :teams="teams" :target="form.target" @close="form.open = false" @saved="onChanged(() => (form.open = false))" />
    <TeamMoveDialog :show="move.open" :team="move.team" :teams="teams" @close="move.open = false" @moved="onChanged(() => (move.open = false))" />
    <TeamGroupsDialog
      :show="groups.open"
      :team="groups.team"
      :platform="session.isPlatformAdmin"
      :own-team-id="ownTeamId"
      @close="groups.open = false"
      @saved="groups.open = false"
    />
    <OutcomeDialog :state="outcome.state.value" @close="outcome.close" />
  </Page>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue'
import { useI18n } from 'vue-i18n'
import { deleteTeam, setTeamStatus } from '@/api/team'
import { errorMessage } from '@/api/errors'
import type { TeamNode } from '@/api/types'
import { GxButton, GxStatusBadge, useToast, type Column } from '@/components/base'
import {
  buildTeamTree, OutcomeDialog, Page, PageHeader, provideOutcome, RowActions, RowActionsProvider, TableEmpty, TreeTable,
  type RowMenuItem
} from '@/components/house'
import { GxIcon } from '@/components/icons'
import { createNativeResolver } from '@/composables/nativeUsers'
import { useTeamScope } from '@/composables/useTeamScope'
import { useSessionStore } from '@/stores/session'
import { heldLabels, settleHeld } from '@/views/platform/settle'
import TeamFormDialog from './TeamFormDialog.vue'
import TeamTabs from './TeamTabs.vue'
import TeamGroupsDialog from './TeamGroupsDialog.vue'
import TeamMoveDialog from './TeamMoveDialog.vue'

const { t } = useI18n()
const toast = useToast()
const session = useSessionStore()
const outcome = provideOutcome()
const scope = useTeamScope()
const resolver = createNativeResolver()

const teams = computed(() => scope.teams.value)
const tree = computed(() => buildTeamTree(teams.value))
const ownTeamId = computed(() => session.member?.team.id ?? 0)
/** Where the actor's scope starts: the root for the platform admin, the own team otherwise. */
const scopeRoot = computed<TeamNode | null>(() => teams.value.find((x) => x.id === (session.member?.scope_root ?? ownTeamId.value)) ?? teams.value[0] ?? null)

const columns = computed<Column[]>(() => [
  { key: 'name', label: t('team.col.name') },
  { key: 'code', label: t('team.col.code') },
  { key: 'status', label: t('team.col.status') },
  { key: 'members', label: t('team.col.members') },
  // Sticky: on a narrow screen the table scrolls sideways and the actions stay in reach.
  { key: 'actions', label: t('team.col.actions'), class: 'sticky right-0 w-[120px] min-w-[120px] bg-inherit' }
])

const isRoot = (x: TeamNode) => x.kind === 'root'
const isOwn = (x: TeamNode) => !session.isPlatformAdmin && x.id === ownTeamId.value

function menuItems(row: TeamNode): RowMenuItem[] {
  const platform = session.isPlatformAdmin
  const statusBlocked = isRoot(row) ? t('team.teams.rootImmutable') : isOwn(row) ? t('team.teams.ownTeam') : undefined
  const disabling = row.status === 'active'
  const items: RowMenuItem[] = [
    { key: 'rename', label: t('team.teams.rename'), icon: 'pencil' },
    { key: 'groups', label: t('team.teams.groups'), icon: 'appstore' },
    {
      key: 'status',
      label: disabling ? t('team.teams.disable') : t('team.teams.enable'),
      icon: disabling ? 'stop' : 'play',
      disabled: !!statusBlocked,
      title: statusBlocked,
      confirm: { title: disabling ? t('team.teams.disable') : t('team.teams.enable'), message: disabling ? t('team.teams.disableMessage', { name: row.name }) : t('team.teams.enableMessage', { name: row.name }) }
    }
  ]
  // Moving and deleting teams are platform-only (teamsvc MoveTeam / DeleteTeam): never offered to team admins.
  if (platform) {
    items.push({ key: 'move', label: t('team.teams.move'), icon: 'folderShare', disabled: isRoot(row), title: isRoot(row) ? t('team.teams.rootImmutable') : undefined })
    items.push({ key: 'sep', label: '', divider: true })
    items.push({
      key: 'delete',
      label: t('team.teams.delete'),
      icon: 'trash',
      danger: true,
      disabled: isRoot(row),
      title: isRoot(row) ? t('team.teams.rootImmutable') : undefined,
      confirm: { title: t('team.teams.deleteTitle'), message: t('team.teams.deleteMessage', { name: row.name }) }
    })
  }
  return items
}

const form = reactive<{ open: boolean; mode: 'create' | 'rename'; target: TeamNode | null }>({ open: false, mode: 'create', target: null })
const move = reactive<{ open: boolean; team: TeamNode | null }>({ open: false, team: null })
const groups = reactive<{ open: boolean; team: TeamNode | null }>({ open: false, team: null })

function openCreate(parent: TeamNode | null) {
  form.mode = 'create'
  form.target = parent
  form.open = true
}

async function onChanged(close: () => void) {
  close()
  await scope.reload()
}

async function onAction(key: string, row: TeamNode): Promise<void> {
  if (key === 'create') openCreate(row)
  else if (key === 'rename') {
    form.mode = 'rename'
    form.target = row
    form.open = true
  } else if (key === 'groups') {
    groups.team = row
    groups.open = true
  } else if (key === 'move') {
    move.team = row
    move.open = true
  } else if (key === 'status') {
    try {
      const res = await setTeamStatus(row.id, row.status === 'active' ? 'disabled' : 'active')
      const skipped = res.data.skipped_protected ?? 0
      outcome.done(res, row.status === 'active' ? t('team.toast.disabled') : t('team.toast.enabled'))
      if (skipped > 0) toast.info(t('team.toast.skippedProtected', { n: skipped }))
      await onChanged(() => {})
    } catch (e) {
      // A team status failure never carries a failed[] report (only delete / group changes do): a plain error.
      toast.error(errorMessage(e))
      await onChanged(() => {})
    }
  } else if (key === 'delete') {
    try {
      const res = await deleteTeam(row.id)
      outcome.done(res, t('team.toast.deleted'))
    } catch (e) {
      // 409 GATEX_TEAM_HAS_BALANCE: removed members of the team still hold balance. The list names them
      // (deleting is platform-only, so the resolve endpoint is available) and each row can be settled.
      outcome.failed(e, { title: t('team.outcome.deleteTitle'), heldLabels: (rows) => heldLabels(resolver, rows), settle: settleHeld })
    }
    await onChanged(() => {})
  }
}

</script>

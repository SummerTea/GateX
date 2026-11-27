<template>
  <div ref="root" class="flex items-center justify-end gap-1" data-test="row-actions" v-bind="$attrs">
    <!-- AIStack DataTable row actions: the main one a small default button, the rest behind a ⋮ text button -->
    <GxButton
      v-if="inline"
      size="sm"
      :danger="inline.danger"
      :disabled="inline.disabled"
      :title="inline.title"
      :aria-label="inline.disabled && inline.title ? `${inline.label}（${inline.title}）` : undefined"
      data-test="row-inline"
      @click="run(inline.key)"
    >
      {{ inline.label }}
    </GxButton>
    <GxDropdown v-if="items.length" align="right" :items="menu" :min-width="120" @select="onSelect">
      <template #trigger="{ triggerAttrs }">
        <GxButton variant="text" size="sm" :aria-label="t('common.more')" :title="t('common.more')" data-test="row-more" v-bind="triggerAttrs">
          <template #icon><GxIcon name="moreVertical" /></template>
        </GxButton>
      </template>
    </GxDropdown>
  </div>
  <RowActionsProvider v-if="!shared" ref="local" />
</template>

<script setup lang="ts">
import { computed, inject, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton, GxDropdown } from '@/components/base'
import { GxIcon } from '@/components/icons'
import RowActionsProvider from './RowActionsProvider.vue'
import { rowActionsKey } from './rowActionsContext'

defineOptions({ inheritAttrs: false })

export interface RowAction {
  key: string
  label: string
  /** Inline: the antd danger default button (red outline); in the menu: the red item. */
  danger?: boolean
  disabled?: boolean
  /** Tooltip; use it to say why the action is disabled. */
  title?: string
}

export interface ConfirmText {
  title?: string
  message?: string
  confirmText?: string
}

export interface RowMenuItem extends RowAction {
  /** `danger` items ask for confirmation unless `confirm: false`. */
  divider?: boolean
  /** Ask before running (default: true for `danger`). An object customises the dialog text. */
  confirm?: boolean | ConfirmText
}

const props = defineProps<{
  /** The single inline action (e.g. 编辑); omit for menu-only rows. */
  inline?: RowAction
  /** Entries of the 更多 dropdown. */
  items: RowMenuItem[]
  /**
   * Awaited action handler. Confirmed items keep the dialog open with a spinner until it settles.
   * `action` is emitted as well.
   */
  handler?: (key: string) => void | Promise<void>
}>()

const emit = defineEmits<{ (e: 'action', key: string): void }>()
const { t } = useI18n()

/** A disabled item shows its reason as visible text (a tooltip alone does not reach keyboard or touch users). */
const menu = computed(() => props.items.map((i) => (i.disabled && i.title ? { ...i, hint: i.title } : i)))

const root = ref<HTMLElement | null>(null)
const local = ref<InstanceType<typeof RowActionsProvider> | null>(null)
/** The table-level provider (RowActionsProvider) if there is one; otherwise a private dialog is rendered. */
const shared = inject(rowActionsKey, null)

/** The row's 更多 trigger if it still exists, else the table container (made focusable). */
function restoreFocus(fallback: HTMLElement | null) {
  const trigger = root.value?.isConnected ? root.value.querySelector<HTMLElement>('[data-test=row-more]') : null
  if (trigger) return trigger.focus()
  if (!fallback?.isConnected) return
  if (!fallback.hasAttribute('tabindex')) fallback.setAttribute('tabindex', '-1')
  fallback.focus()
}

function run(key: string): void | Promise<void> {
  emit('action', key)
  return props.handler?.(key)
}

function onSelect(key: string) {
  const item = props.items.find((i) => i.key === key)
  if (!item) return
  const confirm = item.confirm ?? !!item.danger
  if (!confirm) {
    void run(key)
    return
  }
  const text: ConfirmText = typeof confirm === 'object' ? confirm : {}
  // The row may be gone once the action ran (delete): remember a stable ancestor to fall back to.
  const fallback = root.value?.closest<HTMLElement>('[data-focus-fallback]') ?? root.value?.closest<HTMLElement>('table') ?? null
  const req = {
    title: text.title ?? t('house.rowActions.confirmTitle'),
    message: text.message ?? t('house.rowActions.confirmMessage'),
    confirmText: text.confirmText ?? item.label,
    danger: !!item.danger,
    run: () => run(key),
    returnFocus: () => restoreFocus(fallback)
  }
  if (shared) shared.request(req)
  else local.value?.request(req)
}
</script>

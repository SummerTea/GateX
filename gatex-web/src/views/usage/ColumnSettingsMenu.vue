<template>
  <UsagePopover :label="t('usageAll.columns.button')" align="right">
    <!-- The gear of GxDataTable's own 列设置 (AIStack DataTable), in the 操作 header. -->
    <template #trigger="{ toggle, open }">
      <span class="inline-flex shrink-0" @click.stop>
        <GxButton
          variant="text"
          size="sm"
          class="h-8 min-w-8 text-ink-500"
          :aria-label="t('usageAll.columns.button')"
          :title="t('usageAll.columns.button')"
          aria-haspopup="dialog"
          :aria-expanded="open"
          data-test="column-settings"
          @click="toggle"
        >
          <template #icon><GxIcon name="gear" /></template>
        </GxButton>
      </span>
    </template>
    <div class="w-56 p-2" data-test="column-panel">
      <ul class="max-h-[60vh] overflow-y-auto" @dragover.prevent>
        <li
          v-for="(k, i) in api.state.order"
          :key="k"
          :draggable="!isFixed(k)"
          class="flex items-center gap-2 rounded px-1.5 py-1 text-body"
          :class="[dragging === k && 'opacity-50', over === i && dragging && dragging !== k && 'bg-brand-50']"
          :data-col="k"
          @dragstart="(e) => onDragStart(e, k)"
          @dragenter.prevent="over = i"
          @drop.prevent="onDrop(i)"
          @dragend="dragging = null"
        >
          <button
            v-if="!isFixed(k)"
            type="button"
            class="cursor-grab rounded text-icon hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
            :aria-label="t('usageAll.columns.move', { name: label(k) })"
            :data-test="`column-move-${k}`"
            @keydown.up.prevent="api.move(k, i - 1)"
            @keydown.down.prevent="api.move(k, i + 1)"
          >
            <GxIcon name="menu" size="14px" />
          </button>
          <span v-else class="inline-block w-[14px]" aria-hidden="true"></span>
          <label class="flex min-w-0 flex-1 items-center gap-2" :class="isFixed(k) ? 'text-fg-muted' : 'cursor-pointer text-fg'">
            <input
              type="checkbox"
              class="gx-checkbox"
              :checked="!api.state.hidden.includes(k)"
              :disabled="isFixed(k)"
              :data-test="`column-toggle-${k}`"
              @change="(e) => api.toggle(k, (e.target as HTMLInputElement).checked)"
            />
            <span class="truncate">{{ label(k) }}</span>
          </label>
        </li>
      </ul>
      <div class="mt-1 border-t border-border pt-2 text-right">
        <GxButton size="sm" variant="link" data-test="column-reset" @click="api.reset">{{ t('usageAll.columns.reset') }}</GxButton>
      </div>
    </div>
  </UsagePopover>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton } from '@/components/base'
import { GxIcon } from '@/components/icons'
import UsagePopover from './UsagePopover.vue'
import { isFixed, type ColumnSettingsApi, type UsageColumnKey } from './platformColumns'

/** 列设置 (AIStack's DataTable column settings): show or hide a column, drag (or arrow keys) to reorder, back to the defaults. */
const props = defineProps<{ api: ColumnSettingsApi }>()
const { t } = useI18n()
const label = (k: UsageColumnKey) => t(`usageAll.column.${k}`)

const dragging = ref<UsageColumnKey | null>(null)
const over = ref<number | null>(null)
function onDragStart(e: DragEvent, k: UsageColumnKey): void {
  if (isFixed(k)) return e.preventDefault()
  dragging.value = k
  e.dataTransfer?.setData('text/plain', k)
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function onDrop(i: number): void {
  if (dragging.value) props.api.move(dragging.value, i)
  dragging.value = null
  over.value = null
}
</script>

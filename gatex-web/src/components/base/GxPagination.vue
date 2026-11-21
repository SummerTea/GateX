<template>
  <div class="flex items-center justify-between border-t border-border bg-surface px-4 py-2">
    <div class="flex flex-1 items-center justify-between sm:hidden">
      <GxButton size="sm" :disabled="page === 1" @click="goToPage(page - 1)">{{ t('pagination.previous') }}</GxButton>
      <span class="text-body text-fg-muted">{{ t('pagination.pageOf', { page, total: totalPages }) }}</span>
      <GxButton size="sm" :disabled="page >= totalPages" @click="goToPage(page + 1)">{{ t('pagination.next') }}</GxButton>
    </div>

    <div class="hidden sm:flex sm:flex-1 sm:items-center sm:justify-between">
      <div class="flex items-center gap-4">
        <p class="text-body text-fg-muted">
          {{ t('pagination.showing') }}
          <span class="font-medium text-fg">{{ fromItem }}</span>
          {{ t('pagination.to') }}
          <span class="font-medium text-fg">{{ toItem }}</span>
          {{ t('pagination.of') }}
          <span class="font-medium text-fg">{{ total }}</span>
          {{ t('pagination.results') }}
        </p>

        <div v-if="showPageSizeSelector" class="flex items-center gap-2">
          <span class="text-body text-fg-muted">{{ t('pagination.perPage') }}</span>
          <div class="w-20">
            <GxSelect
              :model-value="pageSize"
              :options="pageSizeSelectOptions"
              :searchable="false"
              @update:model-value="handlePageSizeChange"
            />
          </div>
        </div>

        <div v-if="showJump" class="flex items-center gap-2">
          <span class="text-body text-fg-muted">{{ t('pagination.jumpTo') }}</span>
          <input
            v-model="jumpPage"
            type="number"
            min="1"
            :max="totalPages"
            class="h-ctl w-20 rounded border border-border-strong bg-surface px-2.5 text-body text-fg outline-none focus:border-brand-500"
            :placeholder="t('pagination.jumpPlaceholder')"
            @keyup.enter="submitJump"
          />
          <GxButton @click="submitJump">{{ t('pagination.jumpAction') }}</GxButton>
        </div>
      </div>

      <nav class="flex items-center gap-1" :aria-label="t('pagination.label')">
        <button
          type="button"
          :disabled="page === 1"
          :aria-label="t('pagination.previous')"
          :class="[pageButtonBase, 'border-border-strong bg-surface text-icon enabled:hover:bg-canvas-hover']"
          @click="goToPage(page - 1)"
        >
          <GxIcon name="chevronLeft" size="16px" />
        </button>

        <button
          v-for="(pageNum, index) in visiblePages"
          :key="`${pageNum}-${index}`"
          type="button"
          :disabled="typeof pageNum !== 'number'"
          :class="[
            pageButtonBase,
            'px-2',
            pageNum === page
              ? 'border-brand-500 bg-brand-50 text-brand-600'
              : 'border-border-strong bg-surface text-fg enabled:hover:bg-canvas-hover',
            typeof pageNum !== 'number' && 'cursor-default border-transparent bg-transparent'
          ]"
          :aria-label="typeof pageNum === 'number' ? t('pagination.goToPage', { page: pageNum }) : undefined"
          :aria-current="pageNum === page ? 'page' : undefined"
          @click="typeof pageNum === 'number' && goToPage(pageNum)"
        >
          {{ pageNum }}
        </button>

        <button
          type="button"
          :disabled="page >= totalPages"
          :aria-label="t('pagination.next')"
          :class="[pageButtonBase, 'border-border-strong bg-surface text-icon enabled:hover:bg-canvas-hover']"
          @click="goToPage(page + 1)"
        >
          <GxIcon name="chevronRight" size="16px" />
        </button>
      </nav>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'
import GxSelect from './GxSelect.vue'
import GxButton from './GxButton.vue'
import { getConfiguredTablePageSizeOptions, normalizeTablePageSize } from './internal/tablePreferences'
import { setPersistedPageSize } from './internal/usePersistedPageSize'

const { t } = useI18n()

const pageButtonBase =
  'inline-flex h-ctl min-w-ctl items-center justify-center rounded border text-body disabled:cursor-not-allowed disabled:opacity-50'

interface Props {
  total: number
  page: number
  pageSize?: number
  pageSizeOptions?: number[]
  showPageSizeSelector?: boolean
  showJump?: boolean
}

interface Emits {
  (e: 'update:page', page: number): void
  (e: 'update:pageSize', pageSize: number): void
}

const props = withDefaults(defineProps<Props>(), {
  pageSize: 20,
  pageSizeOptions: () => getConfiguredTablePageSizeOptions(),
  showPageSizeSelector: true,
  showJump: false
})

const emit = defineEmits<Emits>()

const totalPages = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))

const fromItem = computed(() => {
  if (props.total === 0) return 0
  return (props.page - 1) * props.pageSize + 1
})

const toItem = computed(() => {
  const to = props.page * props.pageSize
  return to > props.total ? props.total : to
})

const pageSizeSelectOptions = computed(() => {
  const options = Array.from(new Set([...props.pageSizeOptions, normalizeTablePageSize(props.pageSize, props.pageSizeOptions)])).sort(
    (a, b) => a - b
  )
  return options.map((size) => ({ value: size, label: String(size) }))
})

const jumpPage = ref('')

const visiblePages = computed(() => {
  const pages: (number | string)[] = []
  const maxVisible = 7
  const total = totalPages.value

  if (total <= maxVisible) {
    for (let i = 1; i <= total; i++) pages.push(i)
  } else {
    pages.push(1)
    const start = Math.max(2, props.page - 2)
    const end = Math.min(total - 1, props.page + 2)
    if (start > 2) pages.push('...')
    for (let i = start; i <= end; i++) pages.push(i)
    if (end < total - 1) pages.push('...')
    pages.push(total)
  }

  return pages
})

const goToPage = (newPage: number) => {
  if (newPage >= 1 && newPage <= totalPages.value && newPage !== props.page) {
    emit('update:page', newPage)
  }
}

const handlePageSizeChange = (value: string | number | boolean | null) => {
  if (value === null || typeof value === 'boolean') return
  const newPageSize = normalizeTablePageSize(typeof value === 'string' ? parseInt(value, 10) : value, props.pageSizeOptions)
  setPersistedPageSize(newPageSize)
  emit('update:pageSize', newPageSize)
}

const submitJump = () => {
  const value = String(jumpPage.value).trim()
  if (!value) return
  const pageNum = Number.parseInt(value, 10)
  if (Number.isNaN(pageNum)) return
  jumpPage.value = ''
  goToPage(Math.min(Math.max(pageNum, 1), totalPages.value))
}
</script>

<template>
  <div class="relative" ref="containerRef">
    <button
      ref="triggerRef"
      type="button"
      @click="toggle"
      :disabled="disabled"
      :aria-expanded="isOpen"
      aria-haspopup="listbox"
      :aria-controls="isOpen ? listboxId : undefined"
      :id="id"
      :aria-label="ariaLabel ?? t('common.selectedOption')"
      :aria-describedby="ariaDescribedby"
      :class="[
        'select-trigger',
        isOpen && 'select-trigger-open',
        error && 'select-trigger-error',
        disabled && 'select-trigger-disabled'
      ]"
      @keydown.down.prevent="onTriggerKeyDown"
      @keydown.up.prevent="onTriggerKeyDown"
    >
      <span :class="['select-value', !hasValue && !(selectedOption && selectedLabel === getOptionLabel(selectedOption)) && 'select-value-placeholder']">
        <slot name="selected" :option="selectedOption">
          {{ selectedLabel }}
        </slot>
      </span>
      <span
        v-if="clearable && hasValue && !disabled"
        class="select-clear"
        role="button"
        tabindex="-1"
        :aria-label="t('common.clearSelection')"
        @click.stop="clearSelection"
        @mousedown.stop
        @keydown.enter.stop.prevent="clearSelection"
      >
        <GxIcon name="close" />
      </span>
      <span class="select-icon">
        <GxIcon
          name="chevronDown"
          size="14px"
          :class="['transition-transform duration-200', isOpen && 'rotate-180']"
        />
      </span>
    </button>

    <!--
      Teleport dropdown out of the trigger's clipping/stacking context: into the open modal that holds the select,
      else to body (useModalPortal).
      ARIA: the list itself is the listbox (named after the trigger); focus stays on the search box (a combobox) or
      on the listbox, and aria-activedescendant names the highlighted option, so ↑/↓ move and Enter picks. Each
      option is focusable (tabindex -1) so assistive tools that list only focusable nodes still see it.
    -->
    <Teleport :to="portalTarget">
      <Transition name="select-dropdown">
        <div
          v-if="isOpen"
          ref="dropdownRef"
          class="select-dropdown-portal"
          :class="[instanceId]"
          :style="dropdownStyle"
          @click.stop
          @mousedown.stop
          @keydown="onDropdownKeyDown"
        >
          <!-- Search input -->
          <div v-if="isSearchable" class="select-search">
            <GxIcon name="magnifier" />
            <input
              ref="searchInputRef"
              v-model="searchQuery"
              type="text"
              role="combobox"
              aria-expanded="true"
              aria-autocomplete="list"
              :aria-controls="listboxId"
              :aria-activedescendant="activeOptionId"
              :placeholder="searchPlaceholderText"
              :aria-label="searchPlaceholderText"
              class="select-search-input"
              @click.stop
            />
          </div>

          <!-- Options list -->
          <div
            :id="listboxId"
            ref="optionsListRef"
            class="select-options"
            role="listbox"
            :tabindex="isSearchable ? undefined : -1"
            :aria-label="listboxLabel"
            :aria-activedescendant="isSearchable ? undefined : activeOptionId"
          >
            <div
              v-for="(option, index) in filteredOptions"
              :id="optionId(index)"
              :key="`${typeof getOptionValue(option)}:${String(getOptionValue(option) ?? '')}`"
              :role="isGroupHeaderOption(option) ? 'presentation' : 'option'"
              :aria-selected="isGroupHeaderOption(option) ? undefined : isSelected(option)"
              :aria-disabled="isGroupHeaderOption(option) ? undefined : isOptionDisabled(option)"
              :aria-label="isGroupHeaderOption(option) || $slots.option ? undefined : getOptionLabel(option) || undefined"
              :tabindex="isGroupHeaderOption(option) ? undefined : -1"
              @click.stop="!isOptionDisabled(option) && selectOption(option)"
              @mouseenter="handleOptionMouseEnter(option, index)"
              :class="[
                'select-option',
                isGroupHeaderOption(option) && 'select-option-group',
                isSelected(option) && 'select-option-selected',
                isOptionDisabled(option) && !isGroupHeaderOption(option) && 'select-option-disabled',
                focusedIndex === index && !isGroupHeaderOption(option) && 'select-option-focused'
              ]"
            >
              <slot name="option" :option="option" :selected="isSelected(option)">
                <GxIcon
                  v-if="option._creatable"
                  name="search"
                  class="flex-shrink-0 text-icon"
                />
                <span class="select-option-label" :class="option._creatable && 'italic text-fg-muted'">{{ getOptionLabel(option) }}</span>
              </slot>
            </div>

            <!-- Empty state -->
            <div v-if="filteredOptions.length === 0" class="select-empty">
              {{ props.loading ? t('common.loading') : emptyTextDisplay }}
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, inject, watch, onUnmounted, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'
import { useOverlayLayer } from './internal/overlayStack'
import { useModalPortal } from './internal/modalPortal'
import { fieldLabelKey } from './internal/fieldLabel'

const { t } = useI18n()

// Instance ID for unique click-outside detection
const instanceId = `select-${Math.random().toString(36).substring(2, 9)}`
/** ids of the listbox and its options (aria-controls / aria-activedescendant). */
const listboxId = `${instanceId}-listbox`
const optionId = (index: number): string => `${instanceId}-option-${index}`

export interface SelectOption {
  value: string | number | boolean | null
  label: string
  disabled?: boolean
  [key: string]: unknown
}

interface Props {
  modelValue: string | number | boolean | null | undefined
  options: SelectOption[] | Array<Record<string, unknown>>
  placeholder?: string
  disabled?: boolean
  error?: boolean
  searchable?: boolean | 'auto'
  searchPlaceholder?: string
  emptyText?: string
  valueKey?: string
  labelKey?: string
  creatable?: boolean
  creatablePrefix?: string
  clearable?: boolean
  id?: string
  ariaLabel?: string
  ariaDescribedby?: string
  /** 远程搜索模式：输入不在本地过滤 options，而是防抖后 emit('search', query)，由父组件请求数据更新 options */
  remote?: boolean
  /** 远程搜索模式下的加载态：options 为空时下拉显示 loading 文案 */
  loading?: boolean
}

interface Emits {
  (e: 'update:modelValue', value: string | number | boolean | null): void
  (e: 'change', value: string | number | boolean | null, option: SelectOption | null): void
  (e: 'search', query: string): void
}

const props = withDefaults(defineProps<Props>(), {
  disabled: false,
  error: false,
  searchable: 'auto',
  creatable: false,
  creatablePrefix: '',
  clearable: false,
  valueKey: 'value',
  labelKey: 'label',
  remote: false,
  loading: false
})

const emit = defineEmits<Emits>()

const isOpen = ref(false)
const searchQuery = ref('')
const focusedIndex = ref(-1)
const containerRef = ref<HTMLElement | null>(null)
const triggerRef = ref<HTMLButtonElement | null>(null)
const searchInputRef = ref<HTMLInputElement | null>(null)
const dropdownRef = ref<HTMLElement | null>(null)
const optionsListRef = ref<HTMLElement | null>(null)
const dropdownPosition = ref<'bottom' | 'top'>('bottom')
const triggerRect = ref<DOMRect | null>(null)
/** Where the dropdown is teleported: the enclosing modal dialog when there is one, else body (chosen on open). */
const portalTarget = useModalPortal(containerRef, isOpen)
const dropdownViewportPadding = 8
const dropdownMinimumWidth = 120

const { zIndex: layerZ } = useOverlayLayer(isOpen, {
  close: () => {
    isOpen.value = false
  },
  closeOnOutside: true,
  contains: (target) => !!(containerRef.value?.contains(target) || dropdownRef.value?.contains(target))
})

// i18n placeholders
const placeholderText = computed(() => props.placeholder ?? t('common.selectOption'))
const searchPlaceholderText = computed(() => props.searchPlaceholder ?? t('common.searchPlaceholder'))
const emptyTextDisplay = computed(() => props.emptyText ?? t('common.noOptionsFound'))

// 远程搜索的防抖间隔（对齐 OpenAIFastPolicyUserSelector 的 300ms 惯例）。
const REMOTE_SEARCH_DEBOUNCE_MS = 300
let remoteSearchTimer: ReturnType<typeof setTimeout> | null = null

const isSearchable = computed(() => {
  // 远程搜索模式始终显示搜索框（选项只是服务端结果的一页）。
  if (props.remote) return true
  if (props.searchable === 'auto') return props.options.length > 5
  return props.searchable
})

// Computed style for teleported dropdown
const dropdownStyle = computed(() => {
  if (!triggerRect.value) return {}

  const rect = triggerRect.value
  const viewportRight = Math.max(dropdownViewportPadding, window.innerWidth - dropdownViewportPadding)
  const left = Math.min(
    Math.max(dropdownViewportPadding, rect.left),
    viewportRight
  )
  const availableWidth = Math.max(0, viewportRight - left)
  const preferredMinWidth = Math.max(dropdownMinimumWidth, rect.width)
  const minWidth = Math.min(preferredMinWidth, availableWidth)
  const style: Record<string, string> = {
    position: 'fixed',
    left: `${left}px`,
    minWidth: `${minWidth}px`,
    maxWidth: `${availableWidth}px`,
    zIndex: String(layerZ.value)
  }

  if (dropdownPosition.value === 'top') {
    style.bottom = `${window.innerHeight - rect.top + 4}px`
  } else {
    style.top = `${rect.bottom + 4}px`
  }

  return style
})

const getOptionValue = (option: any): any => {
  if (typeof option === 'object' && option !== null) {
    return option[props.valueKey]
  }
  return option
}

const getOptionLabel = (option: any): string => {
  if (typeof option === 'object' && option !== null) {
    return String(option[props.labelKey] ?? '')
  }
  return String(option ?? '')
}

const isOptionDisabled = (option: any): boolean => {
  if (typeof option === 'object' && option !== null) {
    return !!option.disabled
  }
  return false
}

const isGroupHeaderOption = (option: any): boolean => {
  if (typeof option === 'object' && option !== null) {
    return option.kind === 'group'
  }
  return false
}

const selectedOption = computed(() => {
  return props.options.find((opt) => getOptionValue(opt) === props.modelValue) || null
})

const hasValue = computed(
  () => props.modelValue !== null && props.modelValue !== undefined && props.modelValue !== ''
)

// Inside a filter row: nothing chosen shows the filter's name (placeholder style), as AIStack's QueryFilter selects do.
const fieldLabel = inject(fieldLabelKey, null)
const GENERIC_ALL = '全部'

const selectedLabel = computed(() => {
  // A named "all" choice (全部分组) says itself; a bare 全部 gives way to the filter's name (AIStack: 全部供应商 / 供应商).
  if (!hasValue.value && fieldLabel?.value) {
    const own = selectedOption.value ? getOptionLabel(selectedOption.value) : ''
    if (own && own !== GENERIC_ALL) return own
    return props.placeholder && props.placeholder !== GENERIC_ALL ? props.placeholder : fieldLabel.value
  }
  if (selectedOption.value) {
    return getOptionLabel(selectedOption.value)
  }
  // In creatable mode, show the raw value if no matching option
  if (props.creatable && props.modelValue) {
    return String(props.modelValue)
  }
  return placeholderText.value
})

const filteredOptions = computed(() => {
  let opts = props.options as any[]
  // 远程搜索模式不在本地过滤（选项即服务端搜索结果的一页）。
  if (isSearchable.value && searchQuery.value && !props.remote) {
    const query = searchQuery.value.toLowerCase()
    opts = opts.filter((opt) => {
      // Match label
      if (getOptionLabel(opt).toLowerCase().includes(query)) return true
      // Also match description if present
      if (opt.description && String(opt.description).toLowerCase().includes(query)) return true
      return false
    })
    // In creatable mode, always prepend a fuzzy search option
    if (props.creatable && searchQuery.value.trim()) {
      const trimmed = searchQuery.value.trim()
      const prefix = props.creatablePrefix || t('common.search')
      opts = [{ [props.valueKey]: trimmed, [props.labelKey]: `${prefix} "${trimmed}"`, _creatable: true }, ...opts]
    }
  }
  return opts
})

const isSelected = (option: any): boolean => {
  return getOptionValue(option) === props.modelValue
}

/** The highlighted option, for aria-activedescendant (none while nothing is highlighted). */
const activeOptionId = computed(() =>
  focusedIndex.value >= 0 && focusedIndex.value < filteredOptions.value.length ? optionId(focusedIndex.value) : undefined
)
/** The listbox is named like the trigger. */
const listboxLabel = computed(() => props.ariaLabel ?? placeholderText.value)

const findNextEnabledIndex = (startIndex: number): number => {
  const opts = filteredOptions.value
  if (opts.length === 0) return -1
  for (let offset = 0; offset < opts.length; offset++) {
    const idx = (startIndex + offset) % opts.length
    if (!isOptionDisabled(opts[idx])) return idx
  }
  return -1
}

const findPrevEnabledIndex = (startIndex: number): number => {
  const opts = filteredOptions.value
  if (opts.length === 0) return -1
  for (let offset = 0; offset < opts.length; offset++) {
    const idx = (startIndex - offset + opts.length) % opts.length
    if (!isOptionDisabled(opts[idx])) return idx
  }
  return -1
}

watch(filteredOptions, () => {
  if (!isOpen.value) return
  focusedIndex.value = findNextEnabledIndex(0)
  if (focusedIndex.value >= 0) scrollToFocused()
})

const handleOptionMouseEnter = (option: any, index: number) => {
  if (isOptionDisabled(option) || isGroupHeaderOption(option)) return
  focusedIndex.value = index
}

// Update trigger rect periodically while open to follow scroll/resize
const updateTriggerRect = () => {
  if (containerRef.value) {
    triggerRect.value = containerRef.value.getBoundingClientRect()
  }
}

const calculateDropdownPosition = () => {
  if (!containerRef.value) return
  updateTriggerRect()

  nextTick(() => {
    if (!dropdownRef.value || !triggerRect.value) return
    const dropdownHeight = dropdownRef.value.offsetHeight || 240
    const spaceBelow = window.innerHeight - triggerRect.value.bottom
    const spaceAbove = triggerRect.value.top

    if (spaceBelow < dropdownHeight && spaceAbove > dropdownHeight) {
      dropdownPosition.value = 'top'
    } else {
      dropdownPosition.value = 'bottom'
    }
  })
}

const toggle = () => {
  if (props.disabled) return
  isOpen.value = !isOpen.value
}

watch(() => props.disabled, (disabled) => {
  if (disabled) isOpen.value = false
})

watch(isOpen, (open) => {
  if (open) {
    calculateDropdownPosition()
    // Reset focused index to current selection or first item
    if (filteredOptions.value.length === 0) {
      focusedIndex.value = -1
    } else {
      const selectedIdx = filteredOptions.value.findIndex(isSelected)
      const initialIdx = selectedIdx >= 0 ? selectedIdx : 0
      focusedIndex.value = isOptionDisabled(filteredOptions.value[initialIdx])
        ? findNextEnabledIndex(initialIdx + 1)
        : initialIdx
    }

    if (isSearchable.value) {
      nextTick(() => searchInputRef.value?.focus())
    } else {
      nextTick(() => optionsListRef.value?.focus())
    }
    // Add scroll listener to update position
    window.addEventListener('scroll', updateTriggerRect, { capture: true, passive: true })
    window.addEventListener('resize', calculateDropdownPosition)
  } else {
    searchQuery.value = ''
    focusedIndex.value = -1
    // 关闭时取消仍在排队的远程搜索（避免关闭后尾随 emit 一次 search(''))。
    if (remoteSearchTimer) {
      clearTimeout(remoteSearchTimer)
      remoteSearchTimer = null
    }
    window.removeEventListener('scroll', updateTriggerRect, { capture: true })
    window.removeEventListener('resize', calculateDropdownPosition)
  }
})

// 远程搜索：输入防抖后交给父组件请求（!isOpen 抑制关闭重置 searchQuery 触发的空 query）。
watch(searchQuery, (query) => {
  if (!props.remote || !isOpen.value) return
  if (remoteSearchTimer) clearTimeout(remoteSearchTimer)
  remoteSearchTimer = setTimeout(() => {
    remoteSearchTimer = null
    emit('search', query.trim())
  }, REMOTE_SEARCH_DEBOUNCE_MS)
})

const selectOption = (option: any) => {
  const value = getOptionValue(option) ?? null
  emit('update:modelValue', value)
  emit('change', value, option)
  isOpen.value = false
  triggerRef.value?.focus()
}

const clearSelection = () => {
  if (props.disabled) return
  emit('update:modelValue', null)
  emit('change', null, null)
}

// Keyboards
const onTriggerKeyDown = () => {
  if (!isOpen.value) {
    isOpen.value = true
  }
}

const onDropdownKeyDown = (e: KeyboardEvent) => {
  if (e.isComposing) return
  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault()
      focusedIndex.value = findNextEnabledIndex(focusedIndex.value + 1)
      if (focusedIndex.value >= 0) scrollToFocused()
      break
    case 'ArrowUp':
      e.preventDefault()
      focusedIndex.value = findPrevEnabledIndex(focusedIndex.value - 1)
      if (focusedIndex.value >= 0) scrollToFocused()
      break
    case 'Enter':
      e.preventDefault()
      if (focusedIndex.value >= 0 && focusedIndex.value < filteredOptions.value.length) {
        const opt = filteredOptions.value[focusedIndex.value]
        if (!isOptionDisabled(opt)) selectOption(opt)
      }
      break
    case 'Escape':
      // 只关闭自己，不让父级浮层（抽屉/对话框）收到同一次 Esc
      e.preventDefault()
      e.stopPropagation()
      isOpen.value = false
      triggerRef.value?.focus()
      break
    case 'Tab':
      // Back to the trigger first, so the browser's Tab moves on from the select (not from the dropdown, which
      // sits at the end of the modal or body) and a modal's focus trap doesn't wrap to its first field.
      isOpen.value = false
      triggerRef.value?.focus()
      break
  }
}

const scrollToFocused = () => {
  nextTick(() => {
    const list = optionsListRef.value
    if (!list) return
    const focusedEl = list.children[focusedIndex.value] as HTMLElement
    if (!focusedEl) return

    if (focusedEl.offsetTop < list.scrollTop) {
      list.scrollTop = focusedEl.offsetTop
    } else if (focusedEl.offsetTop + focusedEl.offsetHeight > list.scrollTop + list.offsetHeight) {
      list.scrollTop = focusedEl.offsetTop + focusedEl.offsetHeight - list.offsetHeight
    }
  })
}

onUnmounted(() => {
  window.removeEventListener('scroll', updateTriggerRect, { capture: true })
  window.removeEventListener('resize', calculateDropdownPosition)
  if (remoteSearchTimer) {
    clearTimeout(remoteSearchTimer)
    remoteSearchTimer = null
  }
})
</script>

<style scoped>
/* antd Select（AIStack tokens：30px、4px 圆角、--border-primary 描边、hover 加深、展开/聚焦边框变蓝无阴影） */
.select-trigger {
  @apply flex h-ctl w-full cursor-pointer items-center justify-between gap-1 rounded bg-white px-[11px] text-body text-fg;
  border: 1px solid var(--border-primary);
  outline: none;
}
.select-trigger:hover {
  border-color: rgba(17, 20, 24, 0.3);
}
.select-trigger:focus-visible,
.select-trigger-open,
.select-trigger-open:hover {
  border-color: #1b52ab;
  outline: none;
}

.select-trigger-error,
.select-trigger-error:hover {
  border-color: #cd4246;
}

.select-trigger-disabled,
.select-trigger-disabled:hover {
  @apply cursor-not-allowed;
  color: rgba(0, 0, 0, 0.25);
  background: rgba(0, 0, 0, 0.04);
  border-color: var(--border-primary);
}

.select-value {
  @apply flex-1 truncate text-left;
}
.select-value-placeholder {
  color: #6e7780;
}

.select-icon {
  @apply flex flex-shrink-0 items-center text-ink-300;
}

.select-clear {
  @apply flex flex-shrink-0 cursor-pointer items-center justify-center rounded text-ink-400 transition-colors;
}
.select-clear:hover {
  @apply text-ink-500;
}
</style>

<style>
/* antd Select 下拉面板：4px 内边距、4px 圆角、二级投影；选中淡蓝底 + brand-600 + 600 字重，悬停 ink-100 */
.select-dropdown-portal {
  @apply w-max min-w-[120px] overflow-hidden rounded bg-white text-fg;
  box-shadow:
    0 6px 16px 0 rgba(0, 0, 0, 0.08),
    0 3px 6px -4px rgba(0, 0, 0, 0.12),
    0 9px 28px 8px rgba(0, 0, 0, 0.05);
  pointer-events: auto !important;
}

.select-dropdown-portal .select-search {
  @apply flex items-center gap-2 border-b border-border px-3 py-1.5 text-ink-400;
}

.select-dropdown-portal .select-search-input {
  @apply flex-1 bg-transparent text-body text-fg focus:outline-none;
}
.select-dropdown-portal .select-search-input::placeholder {
  color: #6e7780;
}

.select-dropdown-portal .select-options {
  @apply max-h-80 overflow-y-auto p-1 outline-none;
}

.select-dropdown-portal .select-option {
  @apply flex min-h-ctl cursor-pointer items-center justify-between gap-2 rounded px-3 py-[5px] text-body text-fg;
  pointer-events: auto !important;
}
.select-dropdown-portal .select-option:hover,
.select-dropdown-portal .select-option-focused {
  @apply bg-ink-100;
}

.select-dropdown-portal .select-option-selected,
.select-dropdown-portal .select-option-selected:hover,
.select-dropdown-portal .select-option-selected.select-option-focused {
  @apply bg-brand-50 font-semibold text-brand-600;
}

.select-dropdown-portal .select-option-disabled,
.select-dropdown-portal .select-option-disabled:hover {
  @apply cursor-not-allowed bg-transparent;
  color: rgba(0, 0, 0, 0.25);
}

.select-dropdown-portal .select-option-group,
.select-dropdown-portal .select-option-group:hover {
  @apply min-h-0 cursor-default select-none bg-transparent pt-2 text-caption text-ink-400;
}

.select-dropdown-portal .select-option-label {
  @apply min-w-0 flex-1 truncate text-left;
}

.select-dropdown-portal .select-empty {
  @apply px-4 py-6 text-center text-body text-ink-400;
}

.select-dropdown-enter-active,
.select-dropdown-leave-active {
  transition: opacity 0.15s ease;
}

.select-dropdown-enter-from,
.select-dropdown-leave-to {
  opacity: 0;
}
</style>

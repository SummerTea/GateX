<template>
  <Teleport to="body">
    <Transition name="modal">
      <div
        v-if="show"
        class="modal-overlay"
        :style="{ zIndex: props.zIndex ?? layerZ }"
        @mousedown="onOverlayDown"
        @mouseup="onOverlayUp"
      >
        <!-- Modal panel -->
        <div
          ref="dialogRef"
          class="modal-content"
          role="dialog"
          aria-modal="true"
          tabindex="-1"
          :aria-labelledby="dialogId"
          :style="{ '--modal-width': widthPx }"
          @keydown="(e) => trapTab(e, dialogRef)"
        >
          <!-- Header (AIStack .app-dialog: 22/64/18/24, the close mark pinned at top 16 / right 20) -->
          <div class="modal-header">
            <h3 :id="dialogId" class="modal-title">
              {{ title }}
            </h3>
          </div>
          <button
            v-if="showCloseButton"
            type="button"
            class="overlay-close modal-close"
            :aria-label="t('common.closeDialog')"
            @click="emit('close')"
          >
            <AntdIcon name="close" size="14px" />
          </button>

          <!-- Body -->
          <div ref="modalBodyRef" class="modal-body">
            <slot></slot>
          </div>

          <!-- Footer -->
          <div v-if="$slots.footer" class="modal-footer">
            <slot name="footer"></slot>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script lang="ts">
let dialogIdCounter = 0
</script>

<script setup lang="ts">
import { computed, watch, ref, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import AntdIcon from './internal/AntdIcon.vue'
import { useOverlayLayer } from './internal/overlayStack'
import { FOCUSABLE, restoreFocus, trapTab } from './internal/focusTrap'

const { t } = useI18n()

// 生成唯一ID以避免多个对话框时ID冲突
const dialogId = `modal-title-${++dialogIdCounter}`

const dialogRef = ref<HTMLElement | null>(null)
const modalBodyRef = ref<HTMLElement | null>(null)
let previousActiveElement: HTMLElement | null = null
let downOnOverlay = false

type DialogSize = 'sm' | 'md' | 'lg' | 'xl'

/** AIStack components/ui/Modal.tsx MODAL_WIDTH */
const MODAL_WIDTH: Record<DialogSize, number> = { sm: 384, md: 512, lg: 672, xl: 896 }

interface Props {
  show: boolean
  title: string
  /** sm=384px 确认/短提示，md=512px 标准表单，lg=672px 多分区表单，xl=896px 宽内容 */
  size?: DialogSize
  closeOnEscape?: boolean
  closeOnClickOutside?: boolean
  showCloseButton?: boolean
  /** 显式覆盖 z-index；默认由浮层栈按打开顺序分配 */
  zIndex?: number
}

interface Emits {
  (e: 'close'): void
}

const props = withDefaults(defineProps<Props>(), {
  size: 'md',
  closeOnEscape: true,
  closeOnClickOutside: false,
  showCloseButton: true,
  zIndex: undefined
})

const emit = defineEmits<Emits>()

const widthPx = computed(() => `${MODAL_WIDTH[props.size]}px`)

const { zIndex: layerZ, isTop } = useOverlayLayer(() => props.show, {
  close: () => emit('close'),
  closeOnEscape: () => props.closeOnEscape,
  lockScroll: true
})

// 仅当按下与抬起都发生在遮罩上才关闭
function onOverlayDown(event: MouseEvent) {
  downOnOverlay = event.target === event.currentTarget && isTop()
}

function onOverlayUp(event: MouseEvent) {
  const shouldClose = downOnOverlay && event.target === event.currentTarget && props.closeOnClickOutside
  downOnOverlay = false
  if (shouldClose) emit('close')
}

watch(
  () => props.show,
  async (isOpen) => {
    if (isOpen) {
      previousActiveElement = document.activeElement as HTMLElement | null
      await nextTick()
      if (modalBodyRef.value) {
        modalBodyRef.value.scrollTop = 0
      }
      dialogRef.value?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    } else {
      restoreFocus(previousActiveElement)
      previousActiveElement = null
    }
  },
  { immediate: true }
)
</script>

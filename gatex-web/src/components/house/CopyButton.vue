<template>
  <button
    type="button"
    class="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-icon transition-colors hover:bg-canvas-hover hover:text-fg"
    :aria-label="label ?? t('house.copy.copy')"
    :title="label ?? t('house.copy.copy')"
    data-test="copy-button"
    @click.stop="copy"
  >
    <GxIcon :name="done ? 'check' : 'copy'" :class="done && 'text-success-500'" />
  </button>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { copyText } from './clipboard'

const props = defineProps<{
  /** Text to copy, or a getter resolved at click time (keeps the value out of the DOM). */
  value: string | (() => string | Promise<string>)
  label?: string
}>()
const emit = defineEmits<{ (e: 'copied'): void }>()

const { t } = useI18n()
const toast = useToast()
const done = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined

async function copy() {
  const text = typeof props.value === 'function' ? await props.value() : props.value
  if (await copyText(text)) {
    done.value = true
    clearTimeout(timer)
    timer = setTimeout(() => (done.value = false), 1500)
    toast.success(t('house.copy.copied'), 1500)
    emit('copied')
  } else {
    toast.error(t('house.copy.failed'))
  }
}

onBeforeUnmount(() => clearTimeout(timer))
</script>

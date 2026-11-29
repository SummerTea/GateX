<template>
  <button
    type="button"
    :class="['gx-btn gx-btn-text gx-btn-sm gx-btn-icon-only', done && 'text-success-500']"
    :aria-label="label ?? t('house.copy.copy')"
    :title="label ?? t('house.copy.copy')"
    data-test="copy-button"
    @click.stop="copy"
  >
    <!-- AIStack copy icon: a small icon-only text button, its icon --icon (the success colour while "copied"); the label is the antd tooltip -->
    <GxIcon :name="done ? 'check' : 'copy'" />
  </button>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { installIconTooltips } from '@/components/base/internal/iconTooltip'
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

onMounted(installIconTooltips)
onBeforeUnmount(() => clearTimeout(timer))
</script>

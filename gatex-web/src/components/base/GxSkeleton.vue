<template>
  <div
    :class="['animate-pulse bg-surface-2', variant === 'circle' ? 'rounded-full' : 'rounded', customClass]"
    :style="style"
  ></div>
</template>

<script setup lang="ts">
import { computed } from 'vue'

interface Props {
  variant?: 'rect' | 'circle' | 'text'
  width?: string | number
  height?: string | number
  class?: string
}

const props = withDefaults(defineProps<Props>(), {
  variant: 'rect',
  width: '100%'
})

// 数字或纯数字字符串按 px；其余（%、em、calc 等）原样使用
function toCssSize(value: string | number | undefined): string | undefined {
  if (value === undefined || value === '') return undefined
  if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(value)) return `${value}px`
  return value
}

const customClass = computed(() => props.class || '')

const style = computed(() => {
  const s: Record<string, string> = {}

  const w = toCssSize(props.width)
  if (w) s.width = w

  const h = toCssSize(props.height)
  if (h) {
    s.height = h
  } else if (props.variant === 'text') {
    s.height = '1em'
    s.marginTop = '0.25em'
    s.marginBottom = '0.25em'
  }

  return s
})
</script>

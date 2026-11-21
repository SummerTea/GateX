<template>
  <GxTag :tone="tone">{{ group.name }}</GxTag>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { GxTag } from '@/components/base'
import type { Group } from '@/api/types'

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger'

const props = defineProps<{ group: Pick<Group, 'name' | 'platform'> }>()

const TONES: Record<string, Tone> = { anthropic: 'warning', openai: 'success', gemini: 'brand' }
const tone = computed<Tone>(() => TONES[props.group.platform] ?? 'neutral')
</script>

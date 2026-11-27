<template>
  <span
    :class="['gx-tag', `gx-tag-${tone}`]"
  >
    <slot />
  </span>
</template>

<script setup lang="ts">
type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger'

// antd Tag: the default (faint fill, hairline) and the status presets (colour text, -bg fill, -border border)
withDefaults(defineProps<{ tone?: Tone }>(), { tone: 'neutral' })

</script>

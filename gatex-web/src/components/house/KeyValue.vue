<template>
  <dl
    class="grid gap-x-4 gap-y-2 text-body"
    :style="{ gridTemplateColumns: `repeat(${columns}, ${labelWidth} minmax(0, 1fr))` }"
    data-test="key-value"
  >
    <template v-for="item in items" :key="item.key">
      <dt class="gx-desc-label">{{ item.label }}</dt>
      <dd class="gx-desc-value min-w-0 break-words">
        <slot :name="`value-${item.key}`" :item="item">{{ item.value ?? '-' }}</slot>
      </dd>
    </template>
  </dl>
</template>

<script setup lang="ts">
export interface KeyValueItem {
  key: string
  label: string
  value?: string | number | null
}

withDefaults(
  defineProps<{
    items: KeyValueItem[]
    /** Label column width, any CSS length. */
    labelWidth?: string
    /** Label/value pairs per row. */
    columns?: number
  }>(),
  { labelWidth: '96px', columns: 1 }
)
</script>

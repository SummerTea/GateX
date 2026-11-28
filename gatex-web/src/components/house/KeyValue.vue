<template>
  <dl class="gx-desc" :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }" data-test="key-value">
    <!--
      antd Descriptions (size small, not bordered), as AIStack's detail cards: each item a row of "label:" and the value
      right after it; `columns` items per row; `labelWidth` gives the labels one fixed width (antd labelStyle).
    -->
    <div v-for="item in items" :key="item.key" class="gx-desc-item">
      <dt class="gx-desc-label" :style="labelWidth ? { width: labelWidth } : undefined">{{ item.label }}</dt>
      <dd class="gx-desc-value">
        <slot :name="`value-${item.key}`" :item="item">{{ item.value ?? '-' }}</slot>
      </dd>
    </div>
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
    /** One width for every label, any CSS length (antd labelStyle); by default each label is as wide as its text. */
    labelWidth?: string
    /** Label/value pairs per row. */
    columns?: number
  }>(),
  { labelWidth: undefined, columns: 1 }
)
</script>

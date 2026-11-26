<template>
  <div>
    <label :for="id" class="mb-1 block text-body text-fg">{{ t('platform.providers.onboard.proxy') }}</label>
    <GxSelect :id="id" :model-value="modelValue" :options="options" :searchable="options.length > 8" :data-test="id" @update:model-value="(v) => emit('update:modelValue', Number(v ?? 0))" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { listAllProxies, type UpstreamProxy } from '@/api/providers'
import { GxSelect } from '@/components/base'

/**
 * The upstream proxy of an account: 不使用代理 (0), then upstream's proxies by name. The list is read once, when the
 * drawer opens (this mounts with it); a failed read leaves the none option and the current value.
 */
const props = defineProps<{ id: string; modelValue: number }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: number): void }>()
const { t } = useI18n()

const proxies = ref<UpstreamProxy[]>([])
const controller = new AbortController()

onMounted(async () => {
  try {
    const list = await listAllProxies(controller.signal)
    proxies.value = Array.isArray(list) ? [...list].sort((a, b) => a.name.localeCompare(b.name)) : []
  } catch {
    /* only the none option and the current value */
  }
})
onBeforeUnmount(() => controller.abort())

const options = computed(() => {
  const opts = [{ value: 0, label: t('platform.providers.onboard.noProxy') }, ...proxies.value.map((p) => ({ value: p.id, label: p.name }))]
  if (props.modelValue && !proxies.value.some((p) => p.id === props.modelValue)) opts.push({ value: props.modelValue, label: `#${props.modelValue}` })
  return opts
})
</script>

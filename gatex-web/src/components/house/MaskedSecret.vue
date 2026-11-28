<template>
  <span class="inline-flex items-center gap-1" data-test="masked-secret">
    <code class="font-mono text-body text-fg" data-test="secret-text">{{ shown }}</code>
    <button
      v-if="revealable"
      type="button"
      class="gx-btn gx-btn-text gx-btn-sm gx-btn-icon-only text-icon hover:text-fg"
      :aria-label="revealed ? t('house.secret.hide') : t('house.secret.show')"
      :title="revealed ? t('house.secret.hide') : t('house.secret.show')"
      data-test="secret-toggle"
      @click.stop="revealed = !revealed"
    >
      <GxIcon :name="revealed ? 'eyeOff' : 'eye'" />
    </button>
    <CopyButton :value="value" />
  </span>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'
import CopyButton from './CopyButton.vue'
import { maskSecret } from './secret'

const props = withDefaults(defineProps<{ value: string; revealable?: boolean }>(), { revealable: false })
const { t } = useI18n()
const revealed = ref(false)
/** The full value is only ever rendered after an explicit reveal. */
const shown = computed(() => (revealed.value ? props.value : maskSecret(props.value)))
</script>

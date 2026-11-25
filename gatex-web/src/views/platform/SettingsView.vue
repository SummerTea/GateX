<template>
  <Page>
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
      <section class="rounded-lg border border-border bg-surface p-4" data-test="settings-features">
        <PanelError v-if="switches.error.value && !current" :message="switches.error.value" data-test="settings-error" @retry="switches.reload" />
        <GxSkeleton v-else-if="!current" height="120px" />
        <div v-else class="space-y-3">
          <label
            v-for="key in SYSTEM_SWITCHES"
            :key="key"
            class="flex items-center justify-between gap-4 rounded border border-border px-3 py-2 text-body text-fg"
            :data-test="`switch-${key}`"
            :data-locked="locked.has(key) ? 'true' : undefined"
            :title="locked.has(key) ? t('platform.settings.lockedByConfig') : undefined"
          >
            <span>{{ t(`platform.settings.switch.${key}`) }}</span>
            <GxToggle
              :model-value="locked.has(key) ? false : current[key]"
              :disabled="locked.has(key) || saving.has(key)"
              @update:model-value="(v) => save(key, v)"
            />
          </label>
        </div>
      </section>
    </div>
  </Page>
</template>

<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { getSystemSwitches, setSystemSwitches, SYSTEM_SWITCHES, type SystemSwitches, type SystemSwitchKey } from '@/api/settings'
import { GxSkeleton, GxToggle, useToast } from '@/components/base'
import { Page } from '@/components/house'
import { useAsyncResource } from '@/composables/useAsyncResource'
import { useFeaturesStore } from '@/stores/features'
import PanelError from '@/views/dashboard/PanelError.vue'

/**
 * 系统设置 (platform administrator): the few upstream switches GateX needs now that the upstream console is
 * hidden (docs/gatex/six-items-plan.md §2). A switch is written on its own as soon as it is flipped
 * (PATCH /gatex/admin/settings with that key only), and only that key is taken from the answer: two flips in
 * quick succession can be answered out of order, and the older answer must not turn the other switch back.
 * A refused write leaves the switch as it was. A switch the server config overrides (`locked`) is shown off and
 * cannot be flipped. The menu and the pages that follow these switches read them again after a write.
 */
const { t } = useI18n()
const toast = useToast()
const features = useFeaturesStore()

const switches = useAsyncResource((signal) => getSystemSwitches(signal))
const current = ref<SystemSwitches | null>(null)
const locked = ref(new Set<SystemSwitchKey>())
watch(
  () => switches.data.value,
  (v) => {
    if (!v) return
    current.value = { ...v.values }
    locked.value = new Set(v.locked)
  },
  { immediate: true }
)
const saving = reactive(new Set<SystemSwitchKey>())

async function save(key: SystemSwitchKey, value: boolean): Promise<void> {
  if (saving.has(key) || locked.value.has(key) || !current.value) return
  saving.add(key)
  try {
    const res = await setSystemSwitches({ [key]: value })
    if (current.value) current.value = { ...current.value, [key]: res.values[key] }
    locked.value = new Set(res.locked)
    toast.success(t('platform.settings.saved'))
    void features.refreshAll()
  } catch (e) {
    toast.error(errorMessage(e, t('platform.settings.saveFailed')))
  } finally {
    saving.delete(key)
  }
}
</script>

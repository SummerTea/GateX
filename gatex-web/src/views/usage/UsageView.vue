<template>
  <Page>
    <PageHeader v-if="errorsOffered" :tabs="tabs" tab-query="tab" />
    <UsageRecordsPanel v-if="tab === 'calls'" :source="ownUsageSource" :key-options="keyOptions" />
    <UsageErrorsPanel v-else :key-options="keyOptions" />
  </Page>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { listKeys } from '@/api/keys'
import { Page, PageHeader, type PageTab } from '@/components/house'
import { decodeEntities } from '@/components/house'
import { useFeaturesStore } from '@/stores/features'
import UsageErrorsPanel from './UsageErrorsPanel.vue'
import UsageRecordsPanel from './UsageRecordsPanel.vue'
import { ownUsageSource } from './usageSource'

/** 调用明细 of the signed-in member: upstream's own usage endpoints (see usageSource.ts). */
const { t } = useI18n()
const route = useRoute()
const features = useFeaturesStore()

/**
 * 错误请求 is offered unless the public settings say the administrator switched it off
 * (allow_user_view_error_requests). While that is unknown the tab stays, and the panel's own 403 handling
 * says so. Without it there is one list and no tab strip.
 */
const errorsOffered = computed(() => features.userErrorView !== false)
const tabs = computed<PageTab[]>(() => [
  { key: 'calls', label: t('usage.tab.calls') },
  { key: 'errors', label: t('usage.tab.errors') }
])
const tab = computed(() => (errorsOffered.value && route.query.tab === 'errors' ? 'errors' : 'calls'))

/** Keys are listed 100 a page; a member has a handful, and the filter stops asking at this many. */
const KEY_PAGE_SIZE = 100
const KEY_OPTION_CAP = 1000

/**
 * The member's own keys for the key filter, all pages of them up to KEY_OPTION_CAP. A deleted key is not
 * in this list; its old records still show under its id.
 */
const keyOptions = ref<Array<{ value: number; label: string }>>([])
const keysController = new AbortController()
onBeforeUnmount(() => keysController.abort())

async function loadKeys(): Promise<void> {
  const all: Array<{ value: number; label: string }> = []
  try {
    for (let page = 1; all.length < KEY_OPTION_CAP; page++) {
      const res = await listKeys({ page, page_size: KEY_PAGE_SIZE }, keysController.signal)
      all.push(...res.items.map((k) => ({ value: k.id, label: decodeEntities(k.name) })))
      if (res.items.length < KEY_PAGE_SIZE || all.length >= res.total) break
    }
  } catch {
    // The filter offers the pages that did arrive.
  }
  if (!keysController.signal.aborted) keyOptions.value = all.slice(0, KEY_OPTION_CAP)
}

onMounted(() => {
  void features.ensure()
  void loadKeys()
})
</script>

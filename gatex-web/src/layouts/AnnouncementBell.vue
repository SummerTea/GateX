<template>
  <button
    type="button"
    class="relative flex h-ctl w-ctl shrink-0 items-center justify-center rounded text-icon transition-colors hover:bg-[rgba(143,153,168,0.15)] active:bg-[rgba(143,153,168,0.3)]"
    :aria-label="unread > 0 ? t('announce.bellUnread', { n: unread }) : t('announce.bell')"
    data-test="bell"
    @click="open"
  >
    <GxIcon name="bell" size="15px" />
    <span v-if="unread > 0" class="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger-500 px-1 text-center text-caption font-semibold leading-4 text-white" data-test="bell-count">{{ unread > 99 ? '99+' : unread }}</span>
  </button>

  <GxDrawer :show="shown" :title="t('announce.title')" size="md" @close="shown = false">
    <div data-test="bell-drawer">
      <!-- Only when there is nothing to show: a refresh that fails keeps the list (and an open announcement) on screen. -->
      <p v-if="error && items.length === 0" class="flex flex-wrap items-center justify-between gap-3 rounded border border-border bg-canvas px-3 py-4 text-body" data-test="bell-error">
        <span>{{ error }}</span>
        <GxButton size="sm" @click="load">{{ t('house.list.retry') }}</GxButton>
      </p>
      <GxSkeleton v-else-if="loading && items.length === 0" height="120px" />
      <p v-else-if="items.length === 0" class="py-10 text-center text-body text-fg-muted" data-test="bell-empty">{{ t('announce.empty') }}</p>
      <ul v-else class="divide-y divide-border">
        <li v-for="a in items" :key="a.id" data-test="bell-item">
          <button type="button" class="flex w-full items-start gap-2 py-3 text-left" :aria-expanded="expanded === a.id" data-test="bell-item-toggle" @click="toggle(a)">
            <span :class="['mt-1.5 h-2 w-2 shrink-0 rounded-full', a.read_at ? 'bg-transparent' : 'bg-danger-500']" :data-test="a.read_at ? 'bell-read' : 'bell-unread'" aria-hidden="true"></span>
            <span class="min-w-0 flex-1">
              <span :class="['block break-words text-body', a.read_at ? 'text-fg' : 'font-medium text-fg']">{{ a.title }}</span>
              <span class="block text-caption text-fg-muted tabular-nums">{{ formatDateTime(a.starts_at || a.created_at) }}</span>
            </span>
            <GxIcon :name="expanded === a.id ? 'chevronUp' : 'chevronDown'" size="14px" class="mt-1 shrink-0 text-icon" />
          </button>
          <!-- Administrator-written text: built from text nodes only (MarkdownLite), never inserted as HTML. -->
          <div v-if="expanded === a.id" class="pb-4 pl-4" data-test="bell-content"><MarkdownLite :source="a.content" /></div>
        </li>
      </ul>
    </div>
  </GxDrawer>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { listAnnouncements, markAnnouncementRead, type UserAnnouncement } from '@/api/announcements'
import { errorMessage } from '@/api/errors'
import { GxButton, GxDrawer, GxSkeleton } from '@/components/base'
import { formatDateTime, MarkdownLite } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { usePolling } from '@/composables/usePolling'

/**
 * The announcements addressed to the signed-in member (upstream GET /announcements; every role). The bell
 * counts the unread ones; opening one shows it and marks it read (POST /announcements/:id/read).
 * The list is read on entry, when the drawer opens and every few minutes while the tab is visible.
 * A read that fails keeps what was read before (the count, the list, an open announcement); the drawer shows
 * the failure only when it has no list to show.
 */
const { t } = useI18n()

const REFRESH_MS = 5 * 60 * 1000

const items = ref<UserAnnouncement[]>([])
const loading = ref(false)
const error = ref('')
const shown = ref(false)
const expanded = ref<number | null>(null)
const unread = computed(() => items.value.filter((a) => !a.read_at).length)

let seq = 0
async function load(): Promise<void> {
  const mine = ++seq
  loading.value = true
  try {
    const list = await listAnnouncements()
    if (mine !== seq) return
    items.value = list
    error.value = ''
  } catch (e) {
    if (mine !== seq) return
    error.value = errorMessage(e)
  } finally {
    if (mine === seq) loading.value = false
  }
}
onMounted(load)
usePolling(() => load(), REFRESH_MS)

function open(): void {
  shown.value = true
  expanded.value = null
  void load()
}

async function toggle(a: UserAnnouncement): Promise<void> {
  if (expanded.value === a.id) {
    expanded.value = null
    return
  }
  expanded.value = a.id
  if (a.read_at) return
  try {
    await markAnnouncementRead(a.id)
    // Shown as read at once; the next list read brings the server's own time.
    items.value = items.value.map((x) => (x.id === a.id ? { ...x, read_at: new Date().toISOString() } : x))
  } catch {
    // Still unread on the server: the dot and the count stay, and opening it again tries again.
  }
}
</script>

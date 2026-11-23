<template>
  <Page>
    <PageHeader v-if="scopes.length > 1" :tabs="tabs" :active-tab="tab" @update:active-tab="onTab">
      <template #scope>
        <nav class="inline-flex overflow-hidden rounded border border-border-strong" :aria-label="t('usage.scope.label')" data-test="billing-scope">
          <RouterLink
            v-for="s in scopes"
            :key="s.key"
            :to="s.to"
            :aria-current="s.key === scope ? 'page' : undefined"
            :class="['flex h-ctl items-center px-3 text-body transition-colors', s.key === scope ? 'bg-brand-50 font-medium text-brand-600' : 'bg-surface text-fg hover:bg-canvas-hover']"
            :data-test="`scope-${s.key}`"
          >
            {{ s.label }}
          </RouterLink>
        </nav>
      </template>
      <!-- Redeem codes, payment orders, plans and promo codes stay in the console (subscriptions are assigned here). -->
      <template v-if="session.isPlatformAdmin" #actions>
        <a href="/console/admin/redeem" class="inline-flex h-ctl items-center gap-1 rounded px-2 text-body text-brand-500 hover:text-brand-600" data-test="billing-console-link">
          {{ t('billing.console') }}
          <GxIcon name="externalLink" size="12px" />
        </a>
      </template>
    </PageHeader>

    <!-- Keyed by scope: each list has its own filters and URL keys, so nothing carries over. -->
    <MyBillingPanel v-if="scope === 'mine'" key="mine" />
    <BalanceOverview v-else-if="scope === 'team'" key="team" />
    <div v-else :id="`tabpanel-${tab}`" role="tabpanel" :aria-labelledby="`tab-${tab}`" class="flex flex-col gap-4">
      <BalanceOverview v-if="tab === 'balances'" key="balances" default-subtree />
      <PlatformTransfersPanel v-else-if="tab === 'transfers'" key="transfers" />
      <SubscriptionsPanel v-else-if="tab === 'subscriptions'" key="subscriptions" />
      <LeftoversPanel v-else key="leftovers" />
    </div>
  </Page>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { Page, PageHeader, type PageTab } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { useSessionStore } from '@/stores/session'
import BalanceOverview from './BalanceOverview.vue'
import LeftoversPanel from './LeftoversPanel.vue'
import MyBillingPanel from './MyBillingPanel.vue'
import PlatformTransfersPanel from './PlatformTransfersPanel.vue'
import SubscriptionsPanel from './SubscriptionsPanel.vue'

/**
 * 账单 & 充值. Whose figures is the route: /billing (我的), /billing/team (团队) and /billing/all (全平台).
 * The routes carry the roles, so the guard answers a typed address the same way the switch decides what to
 * offer: a member has only 我的 and no switch at all. Members have no top-up of their own.
 */
const props = withDefaults(defineProps<{ scope?: 'mine' | 'team' | 'all' }>(), { scope: 'mine' })
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const session = useSessionStore()

const scopes = computed(() => {
  const out = [{ key: 'mine', label: t('usage.scope.mine'), to: '/billing' }]
  if (session.roles.includes('team_admin') || session.isPlatformAdmin) out.push({ key: 'team', label: t('usage.scope.team'), to: '/billing/team' })
  if (session.isPlatformAdmin) out.push({ key: 'all', label: t('usage.scope.all'), to: '/billing/all' })
  return out
})

const TABS = ['balances', 'transfers', 'subscriptions', 'leftovers'] as const
type Tab = (typeof TABS)[number]
/** The platform-wide view has four panels (the third assigns subscriptions); the tab is in the URL (`?tab=`), 余额 being the default. */
const tab = computed<Tab>(() => {
  const q = String(route.query.tab ?? '')
  return (TABS as readonly string[]).includes(q) ? (q as Tab) : 'balances'
})
const tabs = computed<PageTab[] | undefined>(() => (props.scope === 'all' ? TABS.map((k) => ({ key: k, label: t(`billing.tab.${k}`) })) : undefined))
// A tab starts clean: the filters and the page of the one before belong to it.
const onTab = (key: string) => void router.replace({ query: key === 'balances' ? {} : { tab: key } })
</script>

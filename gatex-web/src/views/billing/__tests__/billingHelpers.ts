import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { mountReal } from '@/components/base/__tests__/real'
import BillingView from '../BillingView.vue'
import { $$, captureRequests, loginAs } from '../../team/__tests__/helpers'

/** 账单 & 充值 on its three routes, as the app declares them (the scope is a route prop). */
export async function openBilling(email: string, url: string, index = 0, setup?: () => void | Promise<void>) {
  const { pinia, session } = await loginAs(email, index)
  // After the (state-resetting) login, before the page mounts: seed data through the API or the mock hooks.
  if (setup) await setup()
  const cap = captureRequests()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/billing', component: BillingView },
      { path: '/billing/team', component: BillingView, props: { scope: 'team' } },
      { path: '/billing/all', component: BillingView, props: { scope: 'all' } },
      { path: '/usage', component: { template: '<i/>' } },
      { path: '/platform/users', component: { template: '<i/>' } },
      { path: '/platform/system', component: { template: '<i/>' } }
    ]
  })
  await router.push(url)
  await router.isReady()
  mountReal(RouterView, { global: { plugins: [router, pinia] } })
  await flushPromises()
  const get = (re: RegExp) => cap.calls.filter((c) => c.method === 'GET' && re.test(c.url))
  return { router, session, cap, get }
}

const rowsOf = (table: string) => $$(`[data-test=${table}] tbody tr`).filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse') && !r.querySelector('[data-test^=list-]'))
export const tableRows = rowsOf
export const cellsOf = (r: Element) => [...r.querySelectorAll('td')].map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
export const text = (sel: string): string => (document.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()

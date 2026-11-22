import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { mountReal } from '@/components/base/__tests__/real'
import UsageView from '../UsageView.vue'
import { $$, captureRequests, loginAs } from '../../team/__tests__/helpers'

/** 调用明细 on its three routes, as the app declares them (the scope is a route prop). */
export async function openUsage(email: string, url: string, index = 0, setup?: () => void | Promise<void>) {
  const { pinia, session } = await loginAs(email, index)
  if (setup) await setup()
  const cap = captureRequests()
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/usage', component: UsageView },
      { path: '/usage/team', component: UsageView, props: { scope: 'team' } },
      { path: '/usage/all', component: UsageView, props: { scope: 'all' } },
      { path: '/keys', component: { template: '<i/>' } }
    ]
  })
  await router.push(url)
  await router.isReady()
  mountReal(RouterView, { global: { plugins: [router, pinia] } })
  await flushPromises()
  const get = (re: RegExp) => cap.calls.filter((c) => c.method === 'GET' && re.test(c.url))
  return { router, session, cap, get }
}

export const tableRows = () => $$('[data-test=usage-table] tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse') && !r.querySelector('[data-test^=list-]'))
export const cellsOf = (r: Element) => [...r.querySelectorAll('td')].map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
export const headers = () => $$('[data-test=usage-table] thead th').map((th) => th.textContent!.trim())
export const labelFor = (text: string) => $$('label').find((l) => l.textContent!.trim() === text)!.getAttribute('for')!

/** jsdom's Response cannot read a jsdom Blob; FileReader can. */
export const readBlob = (b: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsText(b)
  })

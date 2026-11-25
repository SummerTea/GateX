import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, RouterView } from 'vue-router'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import { setMockComplianceRequired, setMockComplianceVersion, setMockLockBeforeRole, MOCK_COMPLIANCE_PHRASE } from '@/api/mock/adminData'
import { listUsers } from '@/api/admin'
import { setMockFault } from '@/api/mock'
import { createAppRouter } from '@/router'
import { pageNav } from '@/session/enter'
import { installHttpHooks } from '@/session/hooks'
import { $, btn, click, loginAs, setInput, waitFor } from '../../team/__tests__/helpers'
import { captureRequests } from '@/views/keys/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
afterEach(() => {
  cap?.stop()
  vi.restoreAllMocks()
  cleanup()
})

async function open(email: string, path: string, setup?: () => void) {
  const { pinia } = await loginAs(email, 0)
  setup?.()
  const router = createAppRouter(createMemoryHistory())
  installHttpHooks(router)
  cap = captureRequests()
  await router.push(path)
  const w = mountReal(RouterView, { global: { plugins: [router, pinia] } })
  await flushPromises()
  return { router, w }
}

const page1 = { page: 1, page_size: 20 }
const accept = () => $('[data-test=compliance-accept]') as HTMLButtonElement
const posts = () => cap.where('POST', '/admin/compliance/accept')

/** Admin on /platform/users, then the server starts answering 423 and the next admin request lands on the page. */
async function lockedOnPage(redirectPath = '/platform/users?status=active') {
  const ctx = await open('admin@gatex.dev', redirectPath)
  await waitFor(() => !!$('[data-test=users-table]'))
  setMockComplianceRequired(true)
  await listUsers(page1).catch(() => {})
  await waitFor(() => !!accept())
  return ctx
}
const typeAndAccept = async () => {
  setInput($<HTMLInputElement>('#compliance-phrase'), MOCK_COMPLIANCE_PHRASE)
  await waitFor(() => !accept().disabled)
  click(accept())
}

describe('423 ADMIN_COMPLIANCE_ACK_REQUIRED', () => {
  it('a platform admin is sent to the page with the way back; nothing is acknowledged automatically', async () => {
    const { router } = await lockedOnPage()
    expect(router.currentRoute.value.name).toBe('compliance')
    expect(router.currentRoute.value.query.redirect).toBe('/platform/users?status=active')
    expect(posts()).toHaveLength(0)
    expect($('[data-test=compliance-phrase]')!.textContent).toBe(MOCK_COMPLIANCE_PHRASE)
    expect($('[data-test=compliance-statement]')!.textContent!.length).toBeGreaterThan(100)
    expect($('[data-test=compliance-version]')).toBeNull() // no side panel repeating the version
  })

  it('accept stays disabled until the exact phrase is typed; then exactly one POST with it, and back to where they were', async () => {
    const { router } = await lockedOnPage()
    expect(accept().disabled).toBe(true)
    setInput($<HTMLInputElement>('#compliance-phrase'), '我已阅读')
    await flushPromises()
    expect(accept().disabled).toBe(true)
    expect(posts()).toHaveLength(0)

    await typeAndAccept()
    await waitFor(() => router.currentRoute.value.name === 'platform-users')
    expect(posts()).toHaveLength(1)
    expect(posts()[0].body).toEqual({ phrase: MOCK_COMPLIANCE_PHRASE, language: 'zh' })
    expect(router.currentRoute.value.query.status).toBe('active')
    await expect(listUsers(page1)).resolves.toBeTruthy()
  })

  it('a rejected phrase (400) shows the translated answer and stays on the page', async () => {
    const { router } = await lockedOnPage('/platform/users')
    setMockFault({ method: 'POST', path: '/admin/compliance/accept', status: 400, body: { code: 'ADMIN_COMPLIANCE_INVALID_PHRASE', message: 'the acknowledgement phrase does not match' }, times: 1 })
    await typeAndAccept()
    await waitFor(() => !!$('[data-test=compliance-submit-error]'))
    expect($('[data-test=compliance-submit-error]')!.textContent).toBe('确认语句与要求的不一致')
    expect(posts()).toHaveLength(1)
    expect(router.currentRoute.value.name).toBe('compliance')
    expect(btn('退出登录')).toBeTruthy()
  })

  it('accept answered with 423 or 500 stays on the page (no redirect loop), with a Chinese message, and can be retried', async () => {
    const { router } = await lockedOnPage('/platform/users')
    setMockFault({ method: 'POST', path: '/admin/compliance/accept', status: 423, body: { code: 'ADMIN_COMPLIANCE_ACK_REQUIRED', message: 'administrator compliance acknowledgement is required' }, times: 1 })
    await typeAndAccept()
    await waitFor(() => !!$('[data-test=compliance-submit-error]'))
    expect($('[data-test=compliance-submit-error]')!.textContent).toBe('需要先确认合规声明')
    expect(router.currentRoute.value.name).toBe('compliance')

    setMockFault({ method: 'POST', path: '/admin/compliance/accept', status: 500, body: { code: 'INTERNAL_ERROR', message: 'Internal server error' }, times: 1 })
    click(accept())
    await waitFor(() => posts().length === 2)
    await waitFor(() => !accept().disabled && !!$('[data-test=compliance-submit-error]'))
    expect(router.currentRoute.value.name).toBe('compliance')

    click(accept()) // the third try goes through
    await waitFor(() => router.currentRoute.value.name === 'platform-users')
    expect(posts()).toHaveLength(3)
  })

  it('a non-admin is never routed to the page: the hook itself refuses (the server answers 423 before the role check)', async () => {
    const { router } = await open('bob@gatex.dev', '/dashboard', () => setMockLockBeforeRole(true))
    await waitFor(() => router.currentRoute.value.name === 'dashboard')
    setMockComplianceRequired(true)
    const replace = vi.spyOn(router, 'replace')
    await expect(listUsers(page1)).rejects.toMatchObject({ status: 423, code: 'ADMIN_COMPLIANCE_ACK_REQUIRED' })
    await flushPromises()
    expect(cap.where('GET', '/gatex/admin/users').length).toBe(1) // the 423 really reached the hook
    expect(replace).not.toHaveBeenCalled()
    expect(router.currentRoute.value.name).toBe('dashboard')
    // typing the URL does not show the page either.
    await router.push('/platform/compliance')
    await flushPromises()
    expect(router.currentRoute.value.name).not.toBe('compliance')
    expect($('[data-test=compliance-accept]')).toBeNull()
  })

  it('several 423s at once make one navigation', async () => {
    const { router } = await open('admin@gatex.dev', '/platform/users')
    await waitFor(() => !!$('[data-test=users-table]'))
    setMockComplianceRequired(true)
    const replace = vi.spyOn(router, 'replace')
    await Promise.all([listUsers(page1), listUsers(page1), listUsers(page1), listUsers(page1)].map((p) => p.catch(() => {})))
    await waitFor(() => router.currentRoute.value.name === 'compliance')
    await flushPromises()
    expect(replace).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['//evil.example', '/platform/dashboard'],
    ['https://evil.example', '/platform/dashboard'],
    ['/\\evil.example', '/platform/dashboard']
  ])('a crafted redirect %s lands on the dashboard and leaves nowhere', async (bad, landing) => {
    const assign = vi.spyOn(pageNav, 'assign').mockImplementation(() => {})
    const { router } = await open('admin@gatex.dev', `/platform/compliance?redirect=${encodeURIComponent(bad)}`)
    setMockComplianceRequired(true)
    await listUsers(page1).catch(() => {})
    await waitFor(() => !!accept()) // already on the page: nothing moves
    await typeAndAccept()
    await waitFor(() => router.currentRoute.value.path === landing)
    expect(assign).not.toHaveBeenCalled()
  })

  it('a /console/ redirect is not followed: the hidden console is never a target, the admin lands on the dashboard', async () => {
    const assign = vi.spyOn(pageNav, 'assign').mockImplementation(() => {})
    const { router } = await open('admin@gatex.dev', `/platform/compliance?redirect=${encodeURIComponent('/console/admin/accounts')}`, () => setMockComplianceRequired(true))
    await waitFor(() => !!accept())
    await typeAndAccept()
    await waitFor(() => router.currentRoute.value.path === '/platform/dashboard')
    expect(assign).not.toHaveBeenCalled()
  })

  it('when nothing is required the page says so and only continues on click', async () => {
    const { router } = await open('admin@gatex.dev', '/platform/compliance?redirect=/keys')
    await waitFor(() => !!$('[data-test=compliance-done]'))
    expect(router.currentRoute.value.name).toBe('compliance')
    expect(posts()).toHaveLength(0)
    click($('[data-test=compliance-continue]'))
    await waitFor(() => router.currentRoute.value.path === '/keys')
  })
})

describe('the statement is tied to the version', () => {
  it('a server that requires another version than the bundled text: notice and link, no way to submit', async () => {
    const { router } = await open('admin@gatex.dev', '/platform/compliance', () => {
      setMockComplianceRequired(true)
      setMockComplianceVersion('v2099.01.01')
    })
    await waitFor(() => !!$('[data-test=compliance-version-mismatch]'))
    const text = $('[data-test=compliance-version-mismatch]')!.textContent!
    expect(text).toContain('v2026.06.10')
    expect(text).toContain('v2099.01.01')
    expect(($('[data-test=compliance-document-link]') as HTMLAnchorElement).href).toBe('https://example.invalid/admin-compliance.zh.md')
    expect($('#compliance-phrase')).toBeNull()
    expect(accept()).toBeNull()
    expect($('[data-test=compliance-statement]')).toBeNull()
    expect(posts()).toHaveLength(0)
    expect(router.currentRoute.value.name).toBe('compliance')
  })

  it('the matching version shows the statement and the phrase field', async () => {
    await open('admin@gatex.dev', '/platform/compliance', () => setMockComplianceRequired(true))
    await waitFor(() => !!accept())
    expect($('[data-test=compliance-version-mismatch]')).toBeNull()
    expect($('#compliance-phrase')).not.toBeNull()
  })
})

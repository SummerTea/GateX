import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, RouterView } from 'vue-router'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import { createPinia, setActivePinia } from 'pinia'
import { listUsers, resetUserPassword } from '@/api/admin'
import { getMe } from '@/api/gatexAuth'
import { createAppRouter } from '@/router'
import { readGatexSession } from '@/session/storage'
import { useSessionStore } from '@/stores/session'
import ProfileView from '../ProfileView.vue'
import { $, $$, click, loginAs, mountView, setInput, spyConsole, waitFor, captureRequests } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  cap?.stop()
  con.restore()
  cleanup()
})

async function open(email = 'alice@gatex.dev', index = 0) {
  cap = captureRequests()
  const r = await mountView(ProfileView, '/profile', email, index)
  await waitFor(() => !!$('[data-test=profile-memberships] tbody tr td'))
  await flushPromises()
  return r
}
const passwordInputs = () => ({
  old: $<HTMLInputElement>('input[name=current-password]'),
  next: $<HTMLInputElement>('input[name=new-password]'),
  again: $<HTMLInputElement>('input[name=confirm-password]')
})
const submitPassword = async (o: string, n: string, c = n) => {
  const f = passwordInputs()
  setInput(f.old, o)
  setInput(f.next, n)
  setInput(f.again, c)
  click($('[data-test=profile-password] button[type=submit]'))
  await flushPromises()
}

describe('ProfileView: account', () => {
  it('shows e-mail, last login and my teams with the current one marked', async () => {
    await open('alice@gatex.dev', 0)
    // read-only fields of the account card (disabled inputs, as AIStack's settings template shows 登录账号)
    const email = $<HTMLInputElement>('[data-test=profile-account] #profile-email')!
    const last = $<HTMLInputElement>('[data-test=profile-account] #profile-last-login')!
    expect(email.value).toBe('alice@gatex.dev')
    expect(email.disabled).toBe(true)
    expect(last.value).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
    expect(last.disabled).toBe(true)
    const rows = $$('[data-test=profile-memberships] tbody tr').filter((r) => r.querySelector('td'))
    expect(rows).toHaveLength(2)
    expect($$('[data-test=current-team]')).toHaveLength(1)
    expect(rows.filter((r) => r.querySelector('[data-test=current-team]'))).toHaveLength(1)
    expect(rows[0].textContent).toContain('团队管理员')
  })

  it('the current team follows the selected membership', async () => {
    const { session } = await open('alice@gatex.dev', 1)
    const current = $$('[data-test=profile-memberships] tbody tr').find((r) => r.querySelector('[data-test=current-team]'))!
    const selected = session.memberships.find((m) => m.member_id === session.member!.member_id)!
    expect(current.textContent).toContain(selected.team.name)
  })

  it('save is disabled until the name changes; a change sends PATCH {display_name} (trimmed) and updates the session', async () => {
    const { session } = await open()
    const save = () => $('[data-test=profile-name-save]') as HTMLButtonElement
    expect(save().disabled).toBe(true)
    setInput($<HTMLInputElement>('#profile-name'), '  Alice Chen  ')
    await flushPromises()
    expect(save().disabled).toBe(false)
    click(save())
    await waitFor(() => cap.where('PATCH', '/gatex/auth/me').length === 1)
    expect(cap.where('PATCH', '/gatex/auth/me')[0].body).toEqual({ display_name: 'Alice Chen' })
    await waitFor(() => session.gatex?.user.display_name === 'Alice Chen')
    await waitFor(() => useToast().toasts.value.some((x) => x.type === 'success' && x.message === '姓名已保存') && save().disabled)
  })

  it('an empty name can be submitted and is refused client side with the reason under the field', async () => {
    await open()
    const save = () => $('[data-test=profile-name-save]') as HTMLButtonElement
    setInput($<HTMLInputElement>('#profile-name'), '   ')
    await flushPromises()
    expect(save().disabled).toBe(false)
    click(save())
    await flushPromises()
    expect($('#profile-name-desc')!.textContent).toBe('请输入姓名')
    expect($<HTMLInputElement>('#profile-name')!.getAttribute('aria-invalid')).toBe('true')
    expect(cap.where('PATCH', '/gatex/auth/me')).toHaveLength(0)
    // typing again takes the message away
    setInput($<HTMLInputElement>('#profile-name'), 'A')
    await flushPromises()
    expect($('#profile-name-desc')).toBeNull()
  })

  it('a profile refresh that was in flight when the name was saved does not bring the old name back', async () => {
    cap = captureRequests()
    const meCalls = () => cap.calls.filter((c) => c.method === 'GET' && c.url === '/gatex/auth/me')
    let sent = 0
    const { session } = await mountView(ProfileView, '/profile', 'alice@gatex.dev', 0, '/profile', async () => {
      // The refresh the page starts on mount answers late, with the user as it was before the save.
      const before = await getMe()
      setMockFault({ method: 'GET', path: '/gatex/auth/me', body: { code: 0, message: 'success', data: before }, delayMs: 250, times: 1 })
      sent = meCalls().length
    })
    const old = session.gatex!.user.display_name
    expect(meCalls()).toHaveLength(sent + 1) // the page's refresh, still pending
    setInput($<HTMLInputElement>('#profile-name'), 'Alice Chen')
    await flushPromises()
    click($('[data-test=profile-name-save]'))
    await waitFor(() => session.gatex?.user.display_name === 'Alice Chen')
    expect(cap.where('PATCH', '/gatex/auth/me')).toHaveLength(1)
    // let the late answer arrive
    await new Promise((r) => setTimeout(r, 400))
    await flushPromises()
    expect(old).not.toBe('Alice Chen')
    expect(session.gatex!.user.display_name).toBe('Alice Chen')
    expect($<HTMLInputElement>('#profile-name')!.value).toBe('Alice Chen')
    expect(readGatexSession()!.user.display_name).toBe('Alice Chen')
  })

  it('a later refresh still updates the name (only the overlapping one is dropped)', async () => {
    const { session } = await open()
    setInput($<HTMLInputElement>('#profile-name'), 'Alice Chen')
    await flushPromises()
    click($('[data-test=profile-name-save]'))
    await waitFor(() => session.gatex?.user.display_name === 'Alice Chen')
    const me = await getMe()
    setMockFault({ method: 'GET', path: '/gatex/auth/me', body: { code: 0, message: 'success', data: { ...me, display_name: 'Renamed Elsewhere' } }, times: 1 })
    await session.refreshProfile()
    expect(session.gatex!.user.display_name).toBe('Renamed Elsewhere')
    await waitFor(() => $<HTMLInputElement>('#profile-name')!.value === 'Renamed Elsewhere')
  })

  it('a server refusal shows under the field', async () => {
    await open()

    setMockFault({ method: 'PATCH', path: '/gatex/auth/me', status: 400, body: { code: 400, message: 'invalid display_name', reason: 'GATEX_INVALID_REQUEST' }, times: 1 })
    setInput($<HTMLInputElement>('#profile-name'), 'Bad')
    await flushPromises()
    click($('[data-test=profile-name-save]'))
    await waitFor(() => $('#profile-name-desc, [id$=-desc]')?.textContent === '请求参数不合法')
  })
})

describe('ProfileView: password', () => {
  it('a wrong current password is rejected with the translated reason and the old one keeps working', async () => {
    const { session } = await open()
    await submitPassword('not-my-password', 'brand-new-pw-1')
    await waitFor(() => !!$('[data-test=profile-password] p.gx-form-error'))
    expect($('[data-test=profile-password] p.gx-form-error')!.textContent).toBe('当前密码错误')
    expect(cap.where('POST', '/gatex/auth/change-password')).toHaveLength(1)
    expect(cap.where('POST', '/gatex/auth/change-password')[0].body).toEqual({ old: 'not-my-password', new: 'brand-new-pw-1' })
    expect(session.mustChangePassword).toBe(false)
  })

  it.each([
    ['too short', 'short', 'short', '密码长度需为 8 至 72 位'],
    ['mismatch', 'brand-new-pw-1', 'brand-new-pw-2', '两次输入的密码不一致'],
    ['unchanged', 'gatex123', 'gatex123', '新密码不能与当前密码相同']
  ])('policy: %s is refused before any request', async (_n, next, again, message) => {
    await open()
    await submitPassword('gatex123', next, again)
    expect($('[data-test=profile-password] p.gx-form-error')!.textContent).toBe(message)
    expect(cap.where('POST', '/gatex/auth/change-password')).toHaveLength(0)
  })

  it('a server policy answer (INVALID_PASSWORD, 400) is translated', async () => {
    await open()
    setMockFault({ method: 'POST', path: '/gatex/auth/change-password', status: 400, body: { code: 400, message: 'password must be 8 to 72 bytes', reason: 'INVALID_PASSWORD' }, times: 1 })
    await submitPassword('gatex123', 'brand-new-pw-1')
    await waitFor(() => !!$('[data-test=profile-password] p.gx-form-error'))
    expect($('[data-test=profile-password] p.gx-form-error')!.textContent).toBe('新密码长度需为 8 至 72 字节')
  })

  it('a correct change succeeds, and only the new password signs in afterwards', async () => {
    await open()
    await submitPassword('gatex123', 'brand-new-pw-1')
    await waitFor(() => useToast().toasts.value.some((x) => x.message === '密码已修改'))
    expect(cap.where('POST', '/gatex/auth/change-password')[0].body).toEqual({ old: 'gatex123', new: 'brand-new-pw-1' })
    // neither password stays in the page
    await flushPromises()
    const f = passwordInputs()
    expect([f.old!.value, f.next!.value, f.again!.value]).toEqual(['', '', ''])
    expect($('[data-test=profile-password] p.gx-form-error')).toBeNull()
    const { login } = await import('@/api/gatexAuth')
    await expect(login('alice@gatex.dev', 'gatex123')).rejects.toMatchObject({ reason: 'INVALID_CREDENTIALS' })
    await expect(login('alice@gatex.dev', 'brand-new-pw-1')).resolves.toBeTruthy()
  })
})

describe('forced password change after an admin reset', () => {
  it('login with the temporary password lands on the change form; after the change the app is entered', async () => {
    // An administrator resets bob's password...
    await loginAs('admin@gatex.dev', 0)
    const bob = (await listUsers({ page: 1, page_size: 50 })).items.find((p) => p.email === 'bob@gatex.dev')!
    const temp = (await resetUserPassword(bob.id)).temp_password
    expect(temp).toMatch(/^Reset-/)

    // ...and bob signs in with it through the real pages (a fresh browser: new pinia, no stored session).
    localStorage.clear()
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = createAppRouter(createMemoryHistory())
    await router.push('/login')
    mountReal(RouterView, { global: { plugins: [router, pinia] } })
    await flushPromises()
    setInput($<HTMLInputElement>('input[type=email]'), 'bob@gatex.dev')
    setInput($<HTMLInputElement>('input[type=password]'), temp)
    $<HTMLFormElement>('form')!.requestSubmit()
    await waitFor(() => router.currentRoute.value.path === '/select-team')
    expect(document.body.textContent).toContain('首次登录需先修改密码')
    expect(useSessionStore().mustChangePassword).toBe(true)

    // The old (temporary) password is required; the new one lets bob in. He has a single team: entered at once.
    const f = passwordInputs()
    setInput(f.old, temp)
    setInput(f.next, 'bobs-own-password-1')
    setInput(f.again, 'bobs-own-password-1')
    click($('form button[type=submit]'))
    await waitFor(() => router.currentRoute.value.path === '/dashboard')
    expect(useSessionStore().mustChangePassword).toBe(false)
    expect(useSessionStore().member).not.toBeNull()
  })
})

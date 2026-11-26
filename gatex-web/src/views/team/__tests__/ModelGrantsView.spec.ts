import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import { patchMockCatalogModel } from '@/api/mock/catalogData'
import { mockModelGrants } from '@/api/mock/modelGrantsData'
import ModelGrantsView from '../ModelGrantsView.vue'
import { $, $$, answered, btn, captureRequests, click, mountView, pickOption, setInput, spyConsole, waitFor } from './helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const holders = () => $$('[data-test=holder]').map((h) => h.querySelector('p')!.textContent!.trim())
const rowOf = (name: string) => $$('tbody tr').find((r) => r.querySelector('[data-test=holder] p')?.textContent!.trim() === name)!
const selected = () => $('#grant-model')!.textContent!.trim()
const toasts = () => useToast().toasts.value.map((x) => x.message)
const holderReads = () => cap.calls.filter((c) => c.method === 'GET' && /\/model-grants\/\d+\/members$/.test(c.url))
const searches = () => cap.calls.filter((c) => c.method === 'GET' && /\/team\/teams\/\d+\/members$/.test(c.url))
const option = (id: number) => $(`[data-test=grant-options] input[data-member="${id}"]`) as HTMLInputElement | null
const modal = () => $$('.modal-content').at(-1)!

async function mount(email = 'admin@gatex.dev', index = 0, url = '/team/model-grants', before?: () => Promise<void>) {
  cap = captureRequests()
  const r = await mountView(ModelGrantsView, '/team/model-grants', email, index, url, before)
  await waitFor(() => holderReads().length > 0 || !!$('[data-test^=list-]'))
  await answered()
  return r
}

async function openAdd() {
  click($('[data-test=grant-add]'))
  await waitFor(() => !!$('[data-test=grant-options]'))
}

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  cap?.stop()
  con.restore()
  cleanup()
})

describe('模型授权: the model and its holders', () => {
  it('opens on the first grantable model; holders with team, granter and a muted tag when not in effect', async () => {
    await mount()
    expect(selected()).toBe('Claude Opus 5.5（claude-opus-5-5）')
    expect(holderReads().map((c) => c.url)).toEqual(['/gatex/team/model-grants/4/members'])
    expect($$('thead th').map((th) => th.textContent!.trim())).toEqual(['成员', '团队', '授权人', '授权时间', '操作'])
    expect(holders()).toEqual(['Alice', 'Bob', 'Erin'])
    expect(rowOf('Bob').textContent).toContain('平台组')
    expect(rowOf('Bob').textContent).toContain('Alice')
    expect(rowOf('Erin').querySelector('[data-test=holder-ineffective]')!.textContent!.trim()).toBe('未生效')
    expect(rowOf('Bob').querySelector('[data-test=holder-ineffective]')).toBeNull()
  })

  it('?model= preselects the model; another pick goes to the address and loads its holders', async () => {
    const { router } = await mount('admin@gatex.dev', 0, '/team/model-grants?model=1', async () => {
      patchMockCatalogModel(1, { access: 'granted' })
    })
    expect(selected()).toBe('GPT-5（gpt-5）')
    expect(holderReads().map((c) => c.url)).toEqual(['/gatex/team/model-grants/1/members'])
    expect($('[data-test=list-empty]')!.textContent).toContain('还没有成员获得授权')
    await pickOption('grant-model', 'Claude Opus 5.5（claude-opus-5-5）')
    await waitFor(() => holders().length === 3)
    expect(router.currentRoute.value.query).toEqual({ model: '4' })
    expect(holderReads().at(-1)!.url).toBe('/gatex/team/model-grants/4/members')
  })

  it('no grantable model: says so and offers nothing to add', async () => {
    await mount('alice@gatex.dev', 1)
    expect($('[data-test=list-empty]')!.textContent).toContain('没有可授权的模型')
    expect(($('[data-test=grant-add]') as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('模型授权: add', () => {
  it('searches the scope; holders are marked and cannot be picked; the pick is granted', async () => {
    await mount()
    await openAdd()
    expect(searches()[0]).toMatchObject({ url: '/gatex/team/teams/1/members', params: { subtree: 1, page: 1, page_size: 50 } })
    expect(option(4)!.disabled).toBe(true)
    expect(option(4)!.closest('label')!.querySelector('[data-test=grant-held]')!.textContent!.trim()).toBe('已授权')
    expect(option(10)!.disabled).toBe(false)
    setInput($('[data-test=grant-search] input') as HTMLInputElement, 'dave')
    await waitFor(() => searches().some((c) => c.params.q === 'dave'))
    await waitFor(() => !option(10) && !!option(11))
    click(option(11))
    await waitFor(() => !!btn('添加（1）', modal()))
    click($('[data-test=grant-save]'))
    await waitFor(() => holders().includes('Dave'))
    expect(cap.where('POST', '/model-grants/4/members')[0].body).toEqual({ member_ids: [11] })
    expect(toasts()).toContain('已添加 1 人')
    expect($('[data-test=grant-options]')).toBeNull()
  })

  it('a refused add keeps the dialog and says why in Chinese', async () => {
    await mount()
    await openAdd()
    patchMockCatalogModel(4, { access: 'all' })
    click(option(10))
    await waitFor(() => !!btn('添加（1）', modal()))
    click($('[data-test=grant-save]'))
    await waitFor(() => !!$('[data-test=grant-error]'))
    expect($('[data-test=grant-error]')!.textContent!.trim()).toBe('这个模型对所有人开放，请先把可用范围设为仅授权成员')
    expect($('[data-test=grant-options]')).not.toBeNull()
    expect(mockModelGrants().some((g) => g.member_id === 10)).toBe(false)
    // The model is no longer one to grant: the list of models is read again.
    await waitFor(() => cap.calls.filter((c) => c.method === 'GET' && c.url === '/gatex/team/model-grants').length >= 2)
  })

  it('the member the request stopped at is marked in the list', async () => {
    await mount()
    await openAdd()
    setMockFault({
      method: 'POST',
      path: '/gatex/team/model-grants/:id/members',
      status: 404,
      body: { code: 404, message: 'member not found', reason: 'GATEX_GRANT_MEMBER_NOT_FOUND', metadata: { member_id: '10' } },
      times: 1
    })
    click(option(10))
    click(option(11))
    await waitFor(() => !!btn('添加（2）', modal()))
    click($('[data-test=grant-save]'))
    await waitFor(() => !!$('[data-test=grant-error]'))
    expect(option(10)!.closest('label')!.hasAttribute('data-failed')).toBe(true)
    expect(option(11)!.closest('label')!.hasAttribute('data-failed')).toBe(false)
  })

  it('a team administrator searches its own team and is not offered itself', async () => {
    await mount('alice@gatex.dev', 0)
    expect(holders()).toEqual(['Alice', 'Bob'])
    await openAdd()
    expect(searches()[0].url).toBe('/gatex/team/teams/2/members')
    expect(option(2)).toBeNull()
    expect(option(4)!.disabled).toBe(true)
    expect(option(10)).not.toBeNull()
  })
})

describe('模型授权: remove', () => {
  it('asks first, then the holder is gone', async () => {
    await mount()
    click(rowOf('Bob').querySelector('[data-test=holder-remove]'))
    await waitFor(() => !!$('.modal-content'))
    expect(modal().textContent).toContain('「Bob」将不能再使用「Claude Opus 5.5」')
    expect(cap.where('DELETE', '/model-grants/')).toHaveLength(0)
    click(btn('移除', modal()))
    await waitFor(() => !holders().includes('Bob'))
    expect(cap.where('DELETE', '/model-grants/4/members/4')).toHaveLength(1)
    expect(toasts()).toContain('已移除授权')
  })

  it('a team administrator has no action on its own grant', async () => {
    await mount('alice@gatex.dev', 0)
    expect(rowOf('Alice').querySelector('[data-test=holder-remove]')).toBeNull()
    expect(rowOf('Bob').querySelector('[data-test=holder-remove]')).not.toBeNull()
  })
})

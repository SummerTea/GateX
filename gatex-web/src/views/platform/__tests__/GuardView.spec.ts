/**
 * 安全防护页面：运行态条、Tab 切换、发布快照、策略乐观锁冲突、内置规则保护、在线演练与账号合规 503。
 *
 * 这里把 `@/api/guard` 整个模块换成 vi.fn()（常量与枚举保留真实值），所以断言的是「页面在什么
 * 响应下渲染成什么样」，不经过 axios 与 mock 后端。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useToast } from '@/components/base'
import { cleanup } from '@/components/base/__tests__/real'
import {
  dryRun,
  getAccountCompliance,
  getPolicy,
  getRuntime,
  listEvents,
  listKeyPolicies,
  listRules,
  listSnapshots,
  publishSnapshot,
  updatePolicy,
  type GuardPolicy,
  type GuardRule,
  type GuardRuntimeStatus
} from '@/api/guard'
import { listAccounts, type ProviderAccount } from '@/api/accounts'
import GuardView from '../GuardView.vue'

vi.mock('@/api/guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/guard')>()
  return {
    ...actual,
    getRuntime: vi.fn(),
    publishSnapshot: vi.fn(),
    getPolicy: vi.fn(),
    updatePolicy: vi.fn(),
    listRules: vi.fn(),
    getRule: vi.fn(),
    createRule: vi.fn(),
    updateRule: vi.fn(),
    deleteRule: vi.fn(),
    batchDeleteRules: vi.fn(),
    batchImportRules: vi.fn(),
    listSnapshots: vi.fn(),
    listKeyPolicies: vi.fn(),
    upsertKeyPolicy: vi.fn(),
    deleteKeyPolicy: vi.fn(),
    getAccountCompliance: vi.fn(),
    updateAccountCompliance: vi.fn(),
    listEvents: vi.fn(),
    getEvent: vi.fn(),
    dryRun: vi.fn()
  }
})

// 合规 Tab 会读供应商账号列表；这里只关心账号合规属性，列表给一条即可。
vi.mock('@/api/accounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/accounts')>()
  return { ...actual, listAccounts: vi.fn() }
})

const runtimeMock = vi.mocked(getRuntime)
const publishMock = vi.mocked(publishSnapshot)
const getPolicyMock = vi.mocked(getPolicy)
const updatePolicyMock = vi.mocked(updatePolicy)
const listRulesMock = vi.mocked(listRules)
const listSnapshotsMock = vi.mocked(listSnapshots)
const listKeyPoliciesMock = vi.mocked(listKeyPolicies)
const listEventsMock = vi.mocked(listEvents)
const dryRunMock = vi.mocked(dryRun)
const getAccountComplianceMock = vi.mocked(getAccountCompliance)
const listAccountsMock = vi.mocked(listAccounts)

/** 轮询到条件成立（不写死 sleep）。 */
const waitFor = (fn: () => boolean) =>
  vi.waitFor(
    () => {
      if (!fn()) throw new Error('condition not met')
    },
    { timeout: 5000, interval: 5 }
  )

const emptyPage = { items: [], total: 0, page: 1, page_size: 20, pages: 0 }

const runtimeOf = (over: Partial<GuardRuntimeStatus> = {}): GuardRuntimeStatus => ({
  ready: true,
  enabled: true,
  fail_mode: 'fail_open',
  snapshot_version: 7,
  policy_version: 4,
  loaded_rules: 12,
  keyword_count: 5,
  whitelist_count: 2,
  builtin_count: 4,
  regex_count: 1,
  ac_nodes: 30,
  key_policy_count: 0,
  last_reload_at: '2025-01-01T00:00:00Z',
  last_build_ms: 8,
  last_error: '',
  last_error_at: null,
  audit_queue_len: 0,
  audit_dropped_total: 0,
  audit_flushed_total: 10,
  audit_errors_total: 0,
  ...over
})

const policy: GuardPolicy = {
  enabled: true,
  fail_mode: 'fail_open',
  sensitive_level_threshold: 3,
  sensitive_default_action: 'warn',
  recalculate_level_after_mask: false,
  header_level_enabled: false,
  header_level_name: '',
  pii_enabled: true,
  attachment_enabled: false,
  attachment_config: { mime_prefixes: [], extensions: [], action: 'warn', data_level: 1 },
  block_http_status: 403,
  block_message: '',
  audit_sample_rate: 100,
  audit_retention_days: 90,
  policy_version: 4,
  active_snapshot_version: 7,
  updated_at: '2025-01-01T00:00:00Z',
  updated_by: 1
}

const ruleOf = (over: Partial<GuardRule> = {}): GuardRule => ({
  id: 1,
  rule_type: 'keyword',
  category: 'pii',
  name: '手机号',
  pattern: '手机号',
  detector_code: '',
  anchor_prefix: '',
  match_mode: 'auto',
  action: 'mask',
  mask_style: 'keep_last_4',
  mask_replacement: '',
  data_level: 3,
  priority: 10,
  enabled: true,
  source: 'console',
  remark: '',
  version: 1,
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2025-01-01T00:00:00Z',
  created_by: 1,
  updated_by: 1,
  ...over
})

const account = { id: 9, name: '账号 A', platform: 'openai' } as unknown as ProviderAccount

/** 挂载页面；`url` 决定初始 Tab（Tab 存在 query 里）。 */
async function mountGuard(url = '/platform/guard') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/platform/guard', component: GuardView }]
  })
  await router.push(url)
  await router.isReady()
  const w = mount(GuardView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  vi.clearAllMocks()
  useToast().clear()
  runtimeMock.mockResolvedValue(runtimeOf())
  getPolicyMock.mockResolvedValue(policy)
  updatePolicyMock.mockResolvedValue(policy)
  listRulesMock.mockResolvedValue(emptyPage)
  listSnapshotsMock.mockResolvedValue(emptyPage)
  listKeyPoliciesMock.mockResolvedValue(emptyPage)
  listEventsMock.mockResolvedValue(emptyPage)
  listAccountsMock.mockResolvedValue(emptyPage)
  publishMock.mockResolvedValue({
    version: 8,
    rule_count: 12,
    checksum: 'abc',
    status: 'published',
    note: '',
    published_at: '2025-01-01T00:00:00Z',
    published_by: 1,
    rolled_back_at: null,
    rolled_back_by: null
  })
})

afterEach(() => {
  cleanup()
})

describe('GuardView: 运行态条', () => {
  it('ready + enabled 显示「运行中」', async () => {
    const { w } = await mountGuard()
    await waitFor(() => !!w.find('[data-test=guard-runtime-state]').exists())
    expect(w.find('[data-test=guard-runtime-state]').text()).toBe('运行中')
    expect(w.find('[data-test=guard-runtime-not-ready]').exists()).toBe(false)
  })

  it('ready 但总开关关闭显示「已就绪 · 总开关关闭」', async () => {
    runtimeMock.mockResolvedValue(runtimeOf({ enabled: false }))
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-runtime-state]').text() === '已就绪 · 总开关关闭')
    expect(w.find('[data-test=guard-runtime-state]').text()).toBe('已就绪 · 总开关关闭')
  })

  it('未就绪且带 last_error 时给出告警与最近错误', async () => {
    runtimeMock.mockResolvedValue(runtimeOf({ ready: false, last_error: 'snapshot load failed' }))
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-runtime-not-ready]').exists())
    const alert = w.find('[data-test=guard-runtime-not-ready]')
    expect(alert.text()).toContain('引擎尚未加载到规则快照')
    expect(alert.text()).toContain('snapshot load failed')
    expect(w.find('[data-test=guard-runtime-state]').text()).toBe('未就绪')
  })

  it('审计队列有丢弃时给出告警', async () => {
    runtimeMock.mockResolvedValue(runtimeOf({ audit_dropped_total: 3 }))
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-audit-warning]').exists())
    expect(w.find('[data-test=guard-audit-warning]').text()).toContain('审计队列出现丢弃或写入失败')
  })

  it('没有丢弃也没有写入失败时不告警', async () => {
    const { w } = await mountGuard()
    await waitFor(() => !!w.find('[data-test=guard-runtime-state]').exists())
    expect(w.find('[data-test=guard-audit-warning]').exists()).toBe(false)
  })
})

describe('GuardView: Tab 切换', () => {
  it('默认是全局策略；点检测规则后 replace 到 query.tab=rules', async () => {
    const { w, router } = await mountGuard()
    const replace = vi.spyOn(router, 'replace')
    expect(w.find('[data-test=guard-policy-tab]').exists()).toBe(true)

    await w.find('[data-test=guard-tab-rules]').trigger('click')
    await flushPromises()

    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace.mock.calls[0][0]).toMatchObject({ query: { tab: 'rules' } })
    expect(router.currentRoute.value.query.tab).toBe('rules')
    await waitFor(() => w.find('[data-test=guard-rules-tab]').exists())
    expect(w.find('[data-test=guard-policy-tab]').exists()).toBe(false)
  })
})

describe('GuardView: 发布快照', () => {
  it('打开弹窗、填说明、发布成功后重新读运行态', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-tab]').exists())
    expect(runtimeMock).toHaveBeenCalledTimes(1)

    await w.find('[data-test=guard-publish-open]').trigger('click')
    await flushPromises()
    const note = w.find('[data-test=guard-publish-note] textarea')
    expect(note.exists()).toBe(true)

    await note.setValue('新增 120 条业务密级词')
    await w.find('[data-test=guard-publish-confirm]').trigger('click')
    await waitFor(() => runtimeMock.mock.calls.length === 2)

    expect(publishMock).toHaveBeenCalledWith('新增 120 条业务密级词')
    expect(runtimeMock).toHaveBeenCalledTimes(2)
  })
})

describe('GuardView: 策略乐观锁冲突', () => {
  it('409 版本冲突时给出提示，重新加载后再次读策略', async () => {
    updatePolicyMock.mockRejectedValueOnce({ reason: 'GATEX_GUARD_VERSION_CONFLICT' })
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-form]').exists())
    expect(getPolicyMock).toHaveBeenCalledTimes(1)

    await w.find('[data-test=guard-policy-form]').trigger('submit')
    await waitFor(() => w.find('[data-test=guard-policy-conflict]').exists())
    expect(w.find('[data-test=guard-policy-conflict]').text()).toContain('策略已被其他人修改')

    await w.find('[data-test=guard-policy-reload]').trigger('click')
    await waitFor(() => getPolicyMock.mock.calls.length === 2)
    expect(getPolicyMock).toHaveBeenCalledTimes(2)
    await waitFor(() => !w.find('[data-test=guard-policy-conflict]').exists())
  })
})

describe('GuardView: 内置规则保护', () => {
  it('builtin 行的删除按钮禁用', async () => {
    listRulesMock.mockResolvedValue({
      items: [ruleOf({ id: 5, rule_type: 'builtin', name: '身份证', pattern: '' })],
      total: 1,
      page: 1,
      page_size: 20,
      pages: 1
    })
    const { w } = await mountGuard('/platform/guard?tab=rules')
    await waitFor(() => w.find('[data-test=guard-rules-delete-5]').exists())
    const del = w.find('[data-test=guard-rules-delete-5]')
    expect((del.element as HTMLButtonElement).disabled).toBe(true)
    expect(del.attributes('title')).toBe('内置规则不可删除')
  })
})

describe('GuardView: 在线演练', () => {
  it('总开关关闭时给出提示，并展示遮挡后的文本', async () => {
    dryRunMock.mockResolvedValue({
      final_action: 'mask',
      data_level: 3,
      sensitive_content: true,
      attachment_hit: false,
      masked: true,
      masked_text: '138****5678',
      hit_count: 1,
      hits: [],
      snapshot_version: 7,
      policy_version: 4,
      latency_us: 120,
      ignore_enabled: true,
      policy_enabled: false
    })
    const { w } = await mountGuard('/platform/guard?tab=dryRun')
    await waitFor(() => w.find('[data-test=guard-dry-run-form]').exists())

    await w.find('[data-test=guard-dry-run-text] textarea').setValue('13812345678')
    await w.find('[data-test=guard-dry-run-form]').trigger('submit')
    await waitFor(() => w.find('[data-test=guard-dry-run-result]').exists())

    expect(dryRunMock).toHaveBeenCalledWith({ text: '13812345678', attachments: [], api_key_id: 0, header_level: 0 })
    expect(w.find('[data-test=guard-dry-run-policy-disabled]').text()).toContain('当前线上总开关处于关闭状态')
    const masked = w.find('[data-test=guard-dry-run-masked] textarea')
    expect((masked.element as HTMLTextAreaElement).value).toBe('138****5678')
  })
})

describe('GuardView: 账号合规 503', () => {
  it('账号服务未接入时给出告警并禁用保存', async () => {
    listAccountsMock.mockResolvedValue({ items: [account], total: 1, page: 1, page_size: 20, pages: 1 })
    getAccountComplianceMock.mockRejectedValueOnce({ reason: 'GATEX_GUARD_ACCOUNT_STORE_UNAVAILABLE' })
    const { w } = await mountGuard('/platform/guard?tab=compliance')
    await waitFor(() => w.find('[data-test=guard-compliance-account-configure]').exists())

    await w.find('[data-test=guard-compliance-account-configure]').trigger('click')
    await waitFor(() => w.find('[data-test=guard-compliance-unavailable]').exists())

    expect(w.find('[data-test=guard-compliance-unavailable]').text()).toContain('账号服务未接入')
    const save = w.find('[data-test=guard-compliance-account-form-save]')
    expect(save.exists()).toBe(true)
    expect((save.element as HTMLButtonElement).disabled).toBe(true)
  })
})

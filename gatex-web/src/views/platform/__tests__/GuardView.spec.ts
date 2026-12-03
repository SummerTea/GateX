/**
 * 安全防护页面（重构后）：单行状态条 + 引擎详情弹窗、4 个 Tab、旧链接兼容（演练 / 发布历史改成抽屉）、
 * 规则页的分段与词表分类卡、策略页的快速上手与高级折叠、合规页的账号密级列、审计页的 93 天窗口拦截。
 *
 * 这里把 `@/api/guard` 整个模块换成 vi.fn()（常量与枚举保留真实值），所以断言的是「页面在什么响应下
 * 渲染成什么样」，不经过 axios 与 mock 后端。
 *
 * GxModal / GxDrawer 的根是 `<Teleport to="body">`，普通 mount 查不到它们的内容，所以统一用
 * `mountReal`（attachTo body + 不 stub Teleport）：`w.find()` 查页面内元素，`$()` 查弹窗 / 抽屉里的元素。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useToast } from '@/components/base'
import { $, $$, cleanup, mountReal } from '@/components/base/__tests__/real'
import {
  dryRun,
  getAccountCompliance,
  getPolicy,
  getRulesSummary,
  getRuntime,
  listEvents,
  listGuardAPIKeys,
  listKeyPolicies,
  listRules,
  listSnapshots,
  publishSnapshot,
  updatePolicy,
  updateRule,
  type GuardAPIKeySummary,
  type GuardEvent,
  type GuardPolicy,
  type GuardRule,
  type GuardRuntimeStatus
} from '@/api/guard'
import { listAccounts, type ProviderAccount } from '@/api/accounts'
import { listUsers } from '@/api/admin'
import GuardAPIKeySelect from '../guard/GuardAPIKeySelect.vue'
import GuardUserSelect from '../guard/GuardUserSelect.vue'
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
    getRulesSummary: vi.fn(),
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
    listGuardAPIKeys: vi.fn(),
    getEvent: vi.fn(),
    dryRun: vi.fn()
  }
})

// 审计页的「用户」筛选会读用户列表；这里不关心候选，给空页即可。
vi.mock('@/api/admin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/admin')>()
  return { ...actual, listUsers: vi.fn() }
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
const summaryMock = vi.mocked(getRulesSummary)
const updateRuleMock = vi.mocked(updateRule)
const listSnapshotsMock = vi.mocked(listSnapshots)
const listKeyPoliciesMock = vi.mocked(listKeyPolicies)
const listEventsMock = vi.mocked(listEvents)
const dryRunMock = vi.mocked(dryRun)
const getAccountComplianceMock = vi.mocked(getAccountCompliance)
const listAccountsMock = vi.mocked(listAccounts)
const listGuardAPIKeysMock = vi.mocked(listGuardAPIKeys)
const listUsersMock = vi.mocked(listUsers)

/** 轮询到条件成立（不写死 sleep）。 */
const waitFor = (fn: () => boolean) =>
  vi.waitFor(
    () => {
      if (!fn()) throw new Error('condition not met')
    },
    { timeout: 5000, interval: 5 }
  )

/** 点一个元素（页面内或 teleport 到 body 的弹窗 / 抽屉里都能用）。 */
async function clickEl(selector: string): Promise<void> {
  const el = $(selector)
  if (!el) throw new Error(`未找到元素：${selector}`)
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await flushPromises()
}

/** 往受控输入框里写值（GxInput / GxTextArea / 原生 input 都走 input 事件）。 */
async function typeInto(selector: string, value: string): Promise<void> {
  const el = $<HTMLInputElement | HTMLTextAreaElement>(selector)
  if (!el) throw new Error(`未找到输入框：${selector}`)
  el.value = value
  el.dispatchEvent(new Event('input'))
  await flushPromises()
}

const text = (selector: string): string => ($(selector)?.textContent ?? '').trim()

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
  cache_l1_hits: 120,
  cache_l2_hits: 30,
  cache_misses: 5,
  cache_redis_errors: 2,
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

const onePage = (items: GuardRule[]) => ({ items, total: items.length, page: 1, page_size: 20, pages: 1 })

/** 审计事件行：只填断言关心的字段，其余给中性默认值。 */
const eventOf = (over: Partial<GuardEvent> = {}): GuardEvent => ({
  id: 1,
  request_id: 'req-1',
  source: 'gateway',
  api_key_id: null,
  user_id: null,
  group_id: null,
  protocol: 'openai',
  endpoint: '/v1/chat/completions',
  model: 'gpt-4o',
  final_action: 'allow',
  data_level: 1,
  sensitive_content: false,
  hit_count: 0,
  hits: [],
  input_excerpt: '',
  latency_us: 1000,
  snapshot_version: 7,
  created_at: '2025-01-01T00:00:00Z',
  user_display_name: '',
  user_email: '',
  team_name: '',
  api_key_name: '',
  api_key_prefix: '',
  api_key_deleted: false,
  ...over
})

/** 分段计数与词表分类卡的数据源。 */
const summary = {
  by_type: {
    builtin: { total: 12, enabled: 7 },
    regex: { total: 13, enabled: 2 },
    keyword: { total: 27427, enabled: 27427 },
    whitelist: { total: 0, enabled: 0 }
  },
  keyword_categories: [
    { category: 'content_illegal', total: 14590, enabled: 14590 },
    { category: 'content_abuse_en', total: 10006, enabled: 10006 }
  ]
}

const account = { id: 9, name: '账号 A', platform: 'openai' } as unknown as ProviderAccount

/** 挂载页面；`url` 决定初始 Tab（Tab 存在 query 里）。 */
async function mountGuard(url = '/platform/guard') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/platform/guard', component: GuardView }]
  })
  await router.push(url)
  await router.isReady()
  const w = mountReal(GuardView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

/** 切到规则页的某个分段（Segmented 的按钮带 data-value）。 */
async function pickSegment(w: Awaited<ReturnType<typeof mountGuard>>['w'], value: string): Promise<void> {
  await waitFor(() => w.find('[data-test=guard-rules-segments]').exists())
  await w.find(`[data-test=guard-rules-segments] button[data-value="${value}"]`).trigger('click')
  await flushPromises()
}

/** 打开 GxSelect 并点选指定文案的选项（下拉被 teleport 到 body）。 */
async function pickLevel(selector: string, label: string): Promise<void> {
  const trigger = $(`${selector} button[aria-haspopup="listbox"]`)
  if (!trigger) throw new Error(`未找到下拉：${selector}`)
  trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await flushPromises()
  const option = $$('.select-dropdown-portal .select-option-label').find((el) => el.textContent?.trim() === label)
  if (!option) throw new Error(`未找到选项：${label}`)
  option.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await flushPromises()
}

/** 打开远程下拉并输入搜索词（防抖 300ms 后才 emit search，调用方自己 waitFor 选项）。 */
async function searchSelect(selector: string, q: string): Promise<void> {
  const trigger = $(`${selector} button[aria-haspopup="listbox"]`)
  if (!trigger) throw new Error(`未找到下拉：${selector}`)
  trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await flushPromises()
  const input = $<HTMLInputElement>('.select-dropdown-portal .select-search-input')
  if (!input) throw new Error('未找到下拉的搜索框')
  input.value = q
  input.dispatchEvent(new Event('input'))
  await flushPromises()
}

/** 点选下拉里指定文案的选项（下拉被 teleport 到 body）。 */
async function clickOption(label: string): Promise<void> {
  const option = $$('.select-dropdown-portal .select-option-label').find((el) => el.textContent?.trim() === label)
  if (!option) throw new Error(`未找到选项：${label}`)
  option.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  await flushPromises()
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  useToast().clear()
  runtimeMock.mockResolvedValue(runtimeOf())
  getPolicyMock.mockResolvedValue(policy)
  updatePolicyMock.mockResolvedValue(policy)
  listRulesMock.mockResolvedValue(emptyPage)
  summaryMock.mockResolvedValue(summary)
  updateRuleMock.mockResolvedValue(ruleOf())
  listSnapshotsMock.mockResolvedValue(emptyPage)
  listKeyPoliciesMock.mockResolvedValue(emptyPage)
  listEventsMock.mockResolvedValue(emptyPage)
  listGuardAPIKeysMock.mockResolvedValue({ items: [] })
  listUsersMock.mockResolvedValue(emptyPage)
  listAccountsMock.mockResolvedValue(emptyPage)
  getAccountComplianceMock.mockResolvedValue({ account_id: 9, max_data_level: 1, is_internal: false, configured: false })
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

describe('GuardView: 状态条', () => {
  it('ready + enabled 显示「运行中」，且没有未就绪告警', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-runtime-state]').text() === '运行中')
    expect(w.find('[data-test=guard-runtime-state]').text()).toBe('运行中')
    expect(w.find('[data-test=guard-runtime-not-ready]').exists()).toBe(false)
  })

  it('ready 但总开关关闭显示「未启用」', async () => {
    runtimeMock.mockResolvedValue(runtimeOf({ enabled: false }))
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-runtime-state]').text() === '未启用')
    expect(w.find('[data-test=guard-runtime-state]').text()).toBe('未启用')
    expect(w.find('[data-test=guard-runtime-not-ready]').exists()).toBe(false)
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
    await waitFor(() => w.find('[data-test=guard-runtime-state]').text() === '运行中')
    expect(w.find('[data-test=guard-audit-warning]').exists()).toBe(false)
  })

  it('状态条给出生效快照与规则总数', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-runtime-snapshot]').text() === 'v7')
    expect(w.find('[data-test=guard-runtime-snapshot]').text()).toBe('v7')
    expect(w.find('[data-test=guard-runtime-rules]').text()).toBe('12')
  })
})

describe('GuardView: 引擎详情弹窗', () => {
  it('打开后展示 8 个引擎指标', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-runtime-state]').text() === '运行中')

    await clickEl('[data-test=guard-engine-detail-open]')
    await waitFor(() => !!$('[data-test=guard-engine-detail]'))

    expect(text('[data-test=guard-engine-ac-nodes]')).toBe('30')
    expect(text('[data-test=guard-engine-build-ms]')).toBe('8 ms')
    expect(text('[data-test=guard-engine-policy]')).toBe('v4')
    expect(text('[data-test=guard-engine-fail-mode]')).toBe('故障放行')
    expect(text('[data-test=guard-engine-audit-inflight]')).toBe('0')
    expect(text('[data-test=guard-engine-audit-dropped]')).toBe('0')
    expect(text('[data-test=guard-engine-audit-errors]')).toBe('0')
    expect(text('[data-test=guard-engine-cache-hits]')).toBe('120 / 30 / 5')
  })

  it('弹窗里的刷新按钮重新读运行态', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-runtime-state]').text() === '运行中')
    expect(runtimeMock).toHaveBeenCalledTimes(1)

    await clickEl('[data-test=guard-engine-detail-open]')
    await waitFor(() => !!$('[data-test=guard-engine-detail]'))

    await clickEl('[data-test=guard-engine-detail-refresh]')
    await waitFor(() => runtimeMock.mock.calls.length === 2)
    expect(runtimeMock).toHaveBeenCalledTimes(2)
  })
})

describe('GuardView: Tab', () => {
  it('默认是全局策略，且只有 4 个 Tab（演练 / 发布历史不再是 Tab）', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-tab]').exists())

    expect(w.find('[data-test=guard-tab-snapshots]').exists()).toBe(false)
    expect(w.find('[data-test=guard-tab-dryRun]').exists()).toBe(false)
    expect(w.findAll('[data-test^="guard-tab-"]')).toHaveLength(4)
  })

  it('点检测规则后 replace 到 query.tab=rules', async () => {
    const { w, router } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-tab]').exists())
    const replace = vi.spyOn(router, 'replace')

    await w.find('[data-test=guard-tab-rules]').trigger('click')
    await flushPromises()

    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace.mock.calls[0][0]).toMatchObject({ query: { tab: 'rules' } })
    expect(router.currentRoute.value.query.tab).toBe('rules')
    await waitFor(() => w.find('[data-test=guard-rules-tab]').exists())
    expect(w.find('[data-test=guard-policy-tab]').exists()).toBe(false)
  })
})

describe('GuardView: 旧链接兼容（抽屉）', () => {
  it('?tab=dryRun 打开演练抽屉并把 URL 换成 policy', async () => {
    const { router } = await mountGuard('/platform/guard?tab=dryRun')
    await waitFor(() => !!$('[data-test=guard-dry-run-drawer]'))
    expect($('[data-test=guard-dry-run-drawer]')).not.toBeNull()
    await waitFor(() => router.currentRoute.value.query.tab === 'policy')
    expect(router.currentRoute.value.query.tab).toBe('policy')
  })

  it('?tab=snapshots 打开发布历史抽屉并把 URL 换成 policy', async () => {
    const { router } = await mountGuard('/platform/guard?tab=snapshots')
    await waitFor(() => !!$('[data-test=guard-snapshots-drawer]'))
    expect($('[data-test=guard-snapshots-drawer]')).not.toBeNull()
    await waitFor(() => router.currentRoute.value.query.tab === 'policy')
    expect(router.currentRoute.value.query.tab).toBe('policy')
  })

  it('状态条上的两个按钮分别打开演练与发布历史抽屉', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-runtime-state]').text() === '运行中')
    expect($('[data-test=guard-dry-run-drawer]')).toBeNull()
    expect($('[data-test=guard-snapshots-drawer]')).toBeNull()

    await clickEl('[data-test=guard-dry-run-open]')
    await waitFor(() => !!$('[data-test=guard-dry-run-drawer]'))
    expect($('[data-test=guard-dry-run-drawer]')).not.toBeNull()

    await clickEl('[data-test=guard-snapshots-open]')
    await waitFor(() => !!$('[data-test=guard-snapshots-drawer]'))
    expect($('[data-test=guard-snapshots-drawer]')).not.toBeNull()
  })
})

describe('GuardView: 发布快照', () => {
  it('打开弹窗、填说明、发布成功后重新读运行态', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-tab]').exists())
    expect(runtimeMock).toHaveBeenCalledTimes(1)

    await clickEl('[data-test=guard-publish-open]')
    await waitFor(() => !!$('[data-test=guard-publish-note] textarea'))
    await typeInto('[data-test=guard-publish-note] textarea', '新增 120 条业务密级词')

    await clickEl('[data-test=guard-publish-confirm]')
    await waitFor(() => runtimeMock.mock.calls.length === 2)

    expect(publishMock).toHaveBeenCalledWith('新增 120 条业务密级词')
    expect(runtimeMock).toHaveBeenCalledTimes(2)
  })

  it('规则草稿写操作后出现「有未发布变更」，发布成功后消失', async () => {
    listRulesMock.mockResolvedValue(onePage([ruleOf({ id: 1, rule_type: 'keyword', enabled: true })]))
    updateRuleMock.mockResolvedValue(ruleOf({ id: 1, rule_type: 'keyword', enabled: false }))
    const { w } = await mountGuard('/platform/guard?tab=rules')

    await pickSegment(w, 'keyword')
    await waitFor(() => w.find('[data-test=guard-rules-toggle-1]').exists())
    await w.find('[data-test=guard-rules-toggle-1]').trigger('click')
    await waitFor(() => w.find('[data-test=guard-unpublished]').exists())
    expect(w.find('[data-test=guard-unpublished]').text()).toBe('有未发布变更')

    await clickEl('[data-test=guard-publish-open]')
    await waitFor(() => !!$('[data-test=guard-publish-note] textarea'))
    await typeInto('[data-test=guard-publish-note] textarea', '发布草稿')
    await clickEl('[data-test=guard-publish-confirm]')

    await waitFor(() => !w.find('[data-test=guard-unpublished]').exists())
    expect(w.find('[data-test=guard-unpublished]').exists()).toBe(false)
  })
})

describe('GuardView: 规则页分段与计数', () => {
  it('默认选中内置识别器分段，分段按钮带 builtin 计数', async () => {
    const { w } = await mountGuard('/platform/guard?tab=rules')
    await waitFor(() => w.find('[data-test=guard-rules-segments]').exists())

    const builtin = w.find('[data-test=guard-rules-segments] button[data-value="builtin"]')
    expect(builtin.exists()).toBe(true)
    expect(builtin.classes()).toContain('is-selected')
    expect(summaryMock).toHaveBeenCalled()
    await waitFor(() => builtin.text().includes('12'))
    expect(builtin.text()).toContain('12')
  })

  it('行内开关切换启用状态：调 updateRule、提示草稿已保存、状态条出现未发布', async () => {
    listRulesMock.mockResolvedValue(onePage([ruleOf({ id: 1, rule_type: 'keyword', enabled: true })]))
    updateRuleMock.mockResolvedValue(ruleOf({ id: 1, rule_type: 'keyword', enabled: false }))
    const { w } = await mountGuard('/platform/guard?tab=rules')

    await pickSegment(w, 'keyword')
    await waitFor(() => w.find('[data-test=guard-rules-toggle-1]').exists())
    await w.find('[data-test=guard-rules-toggle-1]').trigger('click')

    await waitFor(() => updateRuleMock.mock.calls.length === 1)
    expect(updateRuleMock.mock.calls[0][0]).toBe(1)
    expect(updateRuleMock.mock.calls[0][1].enabled).toBe(false)

    await waitFor(() => useToast().toasts.value.some((item) => item.message.includes('草稿已保存')))
    await waitFor(() => w.find('[data-test=guard-unpublished]').exists())
    expect(w.find('[data-test=guard-unpublished]').exists()).toBe(true)
  })

  it('词表分类卡按分类筛选，再点一次取消', async () => {
    const { w } = await mountGuard('/platform/guard?tab=rules')
    await pickSegment(w, 'keyword')
    await waitFor(() => w.find('[data-test=guard-rules-category-cards]').exists())

    const card = w.find('[data-test=guard-rules-category-content_illegal]')
    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('违法违禁')
    expect(card.text()).toContain('14590')

    await card.trigger('click')
    await waitFor(() => listRulesMock.mock.calls.some((call) => call[0].category === 'content_illegal'))
    expect(listRulesMock.mock.calls.some((call) => call[0].category === 'content_illegal')).toBe(true)

    await w.find('[data-test=guard-rules-category-content_illegal]').trigger('click')
    await waitFor(() => listRulesMock.mock.calls[listRulesMock.mock.calls.length - 1][0].category === '')
    expect(listRulesMock.mock.calls[listRulesMock.mock.calls.length - 1][0].category).toBe('')
  })

  it('加白名单：弹窗预填白名单类型、词条与名称', async () => {
    listRulesMock.mockResolvedValue(onePage([ruleOf({ id: 1, rule_type: 'keyword', pattern: '手机号', enabled: true })]))
    const { w } = await mountGuard('/platform/guard?tab=rules')

    await pickSegment(w, 'keyword')
    await waitFor(() => w.find('[data-test=guard-rules-whitelist-1]').exists())
    await w.find('[data-test=guard-rules-whitelist-1]').trigger('click')

    await waitFor(() => !!$('[data-test=guard-rule-modal]'))
    expect($('[data-test=guard-rule-modal]')).not.toBeNull()
    expect(text('[data-test=guard-rule-type]')).toContain('白名单')
    expect($<HTMLTextAreaElement>('[data-test=guard-rule-pattern] textarea')!.value).toBe('手机号')
    // GxInput 把 data-test 透传到 <input> 本身（inheritAttrs: false + v-bind="inputAttrs"）
    expect($<HTMLInputElement>('[data-test=guard-rule-name]')!.value).toBe('白名单: 手机号')
  })

  it('内置规则行的删除按钮禁用并说明原因', async () => {
    listRulesMock.mockResolvedValue(onePage([ruleOf({ id: 5, rule_type: 'builtin', name: '身份证', pattern: '' })]))
    const { w } = await mountGuard('/platform/guard?tab=rules')
    await waitFor(() => w.find('[data-test=guard-rules-delete-5]').exists())

    const del = w.find('[data-test=guard-rules-delete-5]')
    expect((del.element as HTMLButtonElement).disabled).toBe(true)
    expect(del.attributes('title')).toBe('内置规则不可删除')
  })
})

describe('GuardView: 策略页', () => {
  it('快速上手引导条可关闭，关闭状态记在 localStorage', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-quick-start]').exists())
    expect(w.find('[data-test=guard-policy-quick-start]').isVisible()).toBe(true)

    await w.find('[data-test=guard-policy-quick-start-close]').trigger('click')
    await flushPromises()

    expect(w.find('[data-test=guard-policy-quick-start]').exists()).toBe(false)
    expect(localStorage.getItem('gatex.guard.policy.quickStartDismissed')).toBe('1')
  })

  it('高级配置默认折叠，点标题栏展开', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-advanced-body]').exists())

    const body = w.find('[data-test=guard-policy-advanced-body]')
    expect(body.exists()).toBe(true)
    expect(body.isVisible()).toBe(false)

    await w.find('[data-test=guard-policy-advanced-toggle]').trigger('click')
    await flushPromises()
    expect(w.find('[data-test=guard-policy-advanced-body]').isVisible()).toBe(true)
  })

  it('常用配置只留 3 项，PII 开关与失效模式不再展示但值仍回传', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-form]').exists())

    // 常用配置：启用安全防护 / 敏感请求兜底动作 / 多模态输入管控
    expect(w.find('[data-test=guard-policy-enabled]').exists()).toBe(true)
    expect(w.find('[data-test=guard-policy-default-action]').exists()).toBe(true)
    expect(w.find('[data-test=guard-policy-attachment-enabled]').exists()).toBe(true)
    // 移除的两项
    expect(w.find('[data-test=guard-policy-pii-enabled]').exists()).toBe(false)
    expect(w.find('[data-test=guard-policy-fail-mode]').exists()).toBe(false)

    // 控件没了，但提交给后端的字段一个不少
    await w.find('[data-test=guard-policy-form]').trigger('submit')
    await waitFor(() => updatePolicyMock.mock.calls.length === 1)
    const sent = updatePolicyMock.mock.calls[0][0]
    expect(sent.pii_enabled).toBe(policy.pii_enabled)
    expect(sent.fail_mode).toBe(policy.fail_mode)
  })

  it('高级配置展开后底部也有保存按钮，与常用配置共用提交', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-advanced-body]').exists())
    await w.find('[data-test=guard-policy-advanced-toggle]').trigger('click')
    await flushPromises()

    const advancedSave = w.find('[data-test=guard-policy-save-advanced]')
    expect(advancedSave.exists()).toBe(true)
    expect(advancedSave.isVisible()).toBe(true)

    await advancedSave.trigger('click')
    await waitFor(() => updatePolicyMock.mock.calls.length === 1)
    expect(updatePolicyMock).toHaveBeenCalledTimes(1)
  })

  it('敏感等级阈值是带中文说明的下拉，选中后提交数字', async () => {
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-policy-form]').exists())

    // 不再是手填数字框：控件是 GxSelect，选项带中文分级说明
    const trigger = $('[data-test=guard-policy-threshold] button[aria-haspopup="listbox"]')
    expect(trigger).not.toBeNull()
    expect($('[data-test=guard-policy-threshold] input')).toBeNull()

    await pickLevel('[data-test=guard-policy-threshold]', 'L5 · 高敏（身份证、银行卡、多模态输入、高危敏感词）')
    expect($('[data-test=guard-policy-threshold]')!.textContent).toContain('L5 · 高敏')

    await w.find('[data-test=guard-policy-form]').trigger('submit')
    await waitFor(() => updatePolicyMock.mock.calls.length === 1)
    // 提交给后端的仍是数字，不是下拉的字符串值
    expect(updatePolicyMock.mock.calls[0][0].sensitive_level_threshold).toBe(5)
  })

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

describe('GuardView: 合规页', () => {
  it('账号表给出最高密级与内网合规两列', async () => {
    listAccountsMock.mockResolvedValue({ items: [account], total: 1, page: 1, page_size: 20, pages: 1 })
    getAccountComplianceMock.mockResolvedValue({ account_id: 9, max_data_level: 3, is_internal: true, configured: true })
    const { w } = await mountGuard('/platform/guard?tab=compliance')

    await waitFor(() => w.find('[data-test=guard-compliance-account-table]').exists())
    const table = w.find('[data-test=guard-compliance-account-table]').text()
    expect(table).toContain('最高密级')
    expect(table).toContain('内网合规')

    await waitFor(() => text('[data-test=guard-compliance-account-level-9]') === 'L3')
    expect(text('[data-test=guard-compliance-account-level-9]')).toBe('L3')
    expect(text('[data-test=guard-compliance-account-internal-9]')).toBe('是')
  })

  it('账号服务未接入（503）时给出告警并禁用保存', async () => {
    listAccountsMock.mockResolvedValue({ items: [account], total: 1, page: 1, page_size: 20, pages: 1 })
    // 列表页读得到（按钮可用），打开表单时账号服务已经不可用。
    getAccountComplianceMock.mockResolvedValueOnce({ account_id: 9, max_data_level: 3, is_internal: true, configured: true })
    getAccountComplianceMock.mockRejectedValue({ reason: 'GATEX_GUARD_ACCOUNT_STORE_UNAVAILABLE' })
    const { w } = await mountGuard('/platform/guard?tab=compliance')

    await waitFor(() => w.find('[data-test=guard-compliance-account-configure]').exists())
    await waitFor(() => !(w.find('[data-test=guard-compliance-account-configure]').element as HTMLButtonElement).disabled)

    await w.find('[data-test=guard-compliance-account-configure]').trigger('click')
    await waitFor(() => w.find('[data-test=guard-compliance-unavailable]').exists())

    expect(w.find('[data-test=guard-compliance-unavailable]').text()).toContain('账号服务未接入')
    await waitFor(() => !!$('[data-test=guard-compliance-account-form-save]'))
    const save = $<HTMLButtonElement>('[data-test=guard-compliance-account-form-save]')!
    expect(save.disabled).toBe(true)
  })
})

describe('GuardView: 审计页', () => {
  it('筛选区换成 QueryFilter，旧的 guard-events-filter 不再存在', async () => {
    const { w } = await mountGuard('/platform/guard?tab=events')
    await waitFor(() => w.find('[data-test=query-filter]').exists())

    expect(w.find('[data-test=query-filter]').exists()).toBe(true)
    expect(w.find('[data-test=guard-events-filter]').exists()).toBe(false)
  })

  it('时间跨度超过 93 天时拦住查询，不发请求', async () => {
    const { w } = await mountGuard('/platform/guard?tab=events')
    await waitFor(() => w.find('[data-test=guard-events-filter-range]').exists())
    await waitFor(() => listEventsMock.mock.calls.length === 1)

    const day = (offset: number): string => {
      const d = new Date()
      d.setDate(d.getDate() + offset)
      const pad = (n: number) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    }

    // 打开日期选择器，把起止日期改成跨度 201 天，再点「应用」。
    const trigger = $('[data-test=guard-events-filter-range] .date-picker-trigger')
    expect(trigger).not.toBeNull()
    ;(trigger as HTMLElement).click()
    await flushPromises()

    const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('.date-picker-dropdown input[type=date]'))
    expect(inputs).toHaveLength(2)
    inputs[0].value = day(-200)
    inputs[0].dispatchEvent(new Event('input'))
    inputs[1].value = day(0)
    inputs[1].dispatchEvent(new Event('input'))
    await flushPromises()

    const apply = document.querySelector<HTMLElement>('.date-picker-actions button')
    expect(apply).not.toBeNull()
    apply!.click()
    await flushPromises()

    await waitFor(() => w.find('[data-test=guard-events-filter-range-error]').exists())
    expect(w.find('[data-test=guard-events-filter-range-error]').text()).toContain('时间跨度不能超过 93 天')

    const before = listEventsMock.mock.calls.length
    await w.find('[data-test=qf-search]').trigger('click')
    await flushPromises()
    expect(listEventsMock.mock.calls.length).toBe(before)
  })

  it('已软删 Key 在 owner 列带「已删除」标记，未删的不带', async () => {
    listEventsMock.mockResolvedValue({
      items: [
        eventOf({ id: 1, api_key_id: 4, api_key_name: 'old', api_key_prefix: 'sk-o****gone', api_key_deleted: true }),
        eventOf({ id: 2, api_key_id: 5, api_key_name: 'live', api_key_prefix: 'sk-l****live' })
      ],
      total: 2,
      page: 1,
      page_size: 20,
      pages: 1
    })
    const { w } = await mountGuard('/platform/guard?tab=events')
    await waitFor(() => w.findAll('[data-test=guard-events-owner]').length === 2)

    const owners = w.findAll('[data-test=guard-events-owner]')
    expect(owners[0].text()).toContain('old')
    expect(owners[0].text()).toContain('已删除')
    expect(owners[1].text()).toContain('live')
    expect(owners[1].text()).not.toContain('已删除')
  })
})

describe('GuardView: 审计筛选的换人与 ID 空间', () => {
  const keyOf = (id: number): GuardAPIKeySummary => ({
    id,
    name: `Key ${id}`,
    key_prefix: 'sk-a***wxyz',
    user_id: 9,
    group_id: null,
    deleted: false
  })

  /** 前 20 条里没有已选 Key，只有精确查询（limit 1）才查得到。 */
  const onlyExactHit = (hit: GuardAPIKeySummary | null) =>
    listGuardAPIKeysMock.mockImplementation(async (f) => ({ items: f.limit === 1 && hit ? [hit] : [] }))

  it('已选 Key 排在 20 名之外但归属确认查得到时不清空', async () => {
    onlyExactHit(keyOf(42))
    const w = mountReal(GuardAPIKeySelect, { props: { modelValue: 42, personId: 1 } })
    await flushPromises()

    await w.setProps({ personId: 2 })
    await flushPromises()

    expect(listGuardAPIKeysMock).toHaveBeenLastCalledWith({ api_key_id: 42, person_id: 2, limit: 1 }, expect.anything())
    expect(w.emitted('update:modelValue')).toBeUndefined()
  })

  it('已软删的已选 Key 仍保留（api_key_id 精确查不过滤 deleted_at）', async () => {
    onlyExactHit({ ...keyOf(42), name: 'Old', deleted: true })
    const w = mountReal(GuardAPIKeySelect, { props: { modelValue: 42, personId: 1 } })
    await flushPromises()

    await w.setProps({ personId: 2 })
    await flushPromises()

    expect(w.emitted('update:modelValue')).toBeUndefined()
    // 唯一一条就是它本身，文案按它刷新（带「已删除」标记）。
    expect(w.find('[data-test=guard-events-filter-api-key]').text()).toContain('Old')
    expect(w.find('[data-test=guard-events-filter-api-key]').text()).toContain('已删除')
  })

  it('归属确认查不到才清空', async () => {
    onlyExactHit(null)
    const w = mountReal(GuardAPIKeySelect, { props: { modelValue: 42, personId: 1 } })
    await flushPromises()

    await w.setProps({ personId: 2 })
    await flushPromises()

    expect(w.emitted('update:modelValue')).toEqual([[null]])
  })

  it('切到裸 user ID 筛选（personId 为空）时保留选择，也不发确认查询', async () => {
    listGuardAPIKeysMock.mockResolvedValue({ items: [] })
    const w = mountReal(GuardAPIKeySelect, { props: { modelValue: 42, personId: 1 } })
    await flushPromises()

    await w.setProps({ personId: '' })
    await flushPromises()

    expect(listGuardAPIKeysMock.mock.calls.some(([f]) => f.limit === 1)).toBe(false)
    expect(w.emitted('update:modelValue')).toBeUndefined()
  })

  it('重置后清掉手输标记：换人时不再豁免归属确认', async () => {
    onlyExactHit(keyOf(42))
    const w = mountReal(GuardAPIKeySelect, { props: { modelValue: null, personId: 1 } })
    await flushPromises()

    // 搜纯数字 → 出现「按 Key ID 精确筛选」，选中它（手输值，不参与自动清空）。
    await searchSelect('[data-test=guard-events-filter-api-key]', '42')
    await waitFor(() => $$('.select-dropdown-portal .select-option-label').some((el) => el.textContent?.trim() === '按 Key ID 42 精确筛选'))
    await clickOption('按 Key ID 42 精确筛选')
    expect(w.emitted('update:modelValue')).toEqual([[42]])

    // 父组件先回填 42，再点重置置 null。
    await w.setProps({ modelValue: 42 })
    await flushPromises()
    await w.setProps({ modelValue: null })
    await flushPromises()

    // 值为空时换人不该发归属确认查询。
    await w.setProps({ personId: 2 })
    await flushPromises()
    expect(listGuardAPIKeysMock.mock.calls.some(([f]) => f.limit === 1)).toBe(false)

    // 值再被回填（例如从 URL 还原）时已不是手输值，换人必须确认归属。
    await w.setProps({ modelValue: 42 })
    await flushPromises()
    await w.setProps({ personId: 3 })
    await flushPromises()
    expect(listGuardAPIKeysMock).toHaveBeenLastCalledWith({ api_key_id: 42, person_id: 3, limit: 1 }, expect.anything())
  })

  it('上游用户 ID 选项与自然人选项的文案分开', async () => {
    listUsersMock.mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20, pages: 0 })
    const w = mountReal(GuardUserSelect, { props: { modelValue: 'user:9' } })
    await flushPromises()
    // 兜底文案写死「上游用户」，不跟自然人混成一个「用户」。
    expect(w.find('[data-test=guard-events-filter-user]').text()).toContain('上游用户 #9')

    await w.find('[data-test=guard-events-filter-user] button[aria-haspopup="listbox"]').trigger('click')
    await flushPromises()
    const input = $<HTMLInputElement>('.select-dropdown-portal .select-search-input')!
    input.value = '9'
    input.dispatchEvent(new Event('input'))
    // 远程搜索防抖 300ms 后才 emit('search')；已选值就是 user:9，所以下拉里只有这一条。
    const optionLabels = () => $$('.select-dropdown-portal .select-option-label').map((el) => el.textContent?.trim() ?? '')
    await waitFor(() => optionLabels().some((l) => l.includes('精确筛选')))

    expect(optionLabels()).toEqual(['按上游用户 ID 9 精确筛选（非自然人）'])
  })
})

describe('GuardView: 演练抽屉', () => {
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
    const { w } = await mountGuard()
    await waitFor(() => w.find('[data-test=guard-runtime-state]').text() === '运行中')

    await clickEl('[data-test=guard-dry-run-open]')
    await waitFor(() => !!$('[data-test=guard-dry-run-form]'))

    await typeInto('[data-test=guard-dry-run-text] textarea', '13812345678')
    $('[data-test=guard-dry-run-form]')!.dispatchEvent(new Event('submit'))
    await waitFor(() => !!$('[data-test=guard-dry-run-result]'))

    expect(dryRunMock).toHaveBeenCalledWith({ text: '13812345678', attachments: [], api_key_id: 0, header_level: 0 })
    expect(text('[data-test=guard-dry-run-policy-disabled]')).toContain('当前线上总开关处于关闭状态')
    expect($<HTMLTextAreaElement>('[data-test=guard-dry-run-masked] textarea')!.value).toBe('138****5678')
  })
})

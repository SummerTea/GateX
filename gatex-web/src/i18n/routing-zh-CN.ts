/** Messages of the 路由策略 page (platform administrator): merged into the catalogue as `routing` by ./index.ts. */
export default {
  console: '在控制台中打开',
  keyword: '搜索',
  keywordPlaceholder: '分组名称',
  platform: '平台',
  loadFailed: '读取分组失败',
  col: {
    name: '分组',
    platform: '平台',
    rate: '倍率',
    type: '类型',
    rpm: 'RPM 上限',
    routing: '模型路由',
    fallback: '回退分组',
    accounts: '账号',
    actions: '操作'
  },
  type: { standard: '标准', subscription: '订阅' },
  inactive: '已停用',
  unlimited: '不限',
  routingOn: '已启用 · {n} 条规则',
  routingOff: '已关闭',
  routingOffRules: '已关闭 · {n} 条规则',
  routingNone: '未启用',
  invalidFallbackTag: '无效请求',
  empty: '暂无分组',
  editRouting: '路由',
  accounts: '账号',
  group: {
    unknown: '分组 #{id}'
  },

  drawer: {
    title: '{name} · 路由',
    loadFailed: '读取分组失败',
    save: '保存',
    saved: '已保存路由设置',
    nothingChanged: '没有改动',
    saveFailed: '保存失败',
    serverRefused: '服务端拒绝了这次保存，没有给出原因。回退分组的校验失败时就是这样，请检查回退分组的设置。',
    modelRouting: '模型路由',
    routingEnabled: '启用模型路由',
    routingUnsupported: '{platform} 分组不使用模型路由，只有 Anthropic、OpenAI 分组支持。',
    noRules: '还没有规则',
    addRule: '添加规则',
    removeRule: '删除规则',
    pattern: '模型模式',
    patternPlaceholder: '例如 claude-opus-* 或 gpt-5*',
    ruleAccounts: '优先使用的账号',
    noAccounts: '该分组没有同平台的账号',
    notInGroup: '账号 #{id}（已不在该分组）',
    problem: {
      pattern: '填写模型模式',
      duplicate: '模型模式重复',
      accounts: '至少选择一个账号'
    },
    blockedProblem: '有规则不完整，保存前先补全或删除',
    fallbackSection: '回退分组',
    fallbackLabel: '回退分组',
    invalidLabel: '无效请求回退分组',
    none: '不设置',
    fallbackUnsupported: '只有 Anthropic 分组可以设置回退分组。',
    fallbackInactive: '该分组没有开启「仅限 Claude Code」，回退分组不会生效。开启请到控制台。',
    invalidUnsupportedPlatform: '只有 Anthropic、Antigravity 分组可以设置无效请求回退分组。',
    invalidUnsupportedSubscription: '订阅分组不能设置无效请求回退分组。',
    invalidBroken: '当前的无效请求回退分组已不符合要求，服务端会拒绝任何保存。先更换或清除它。',
    blocked: {
      claudeCodeOnly: '已开启「仅限 Claude Code」',
      cycle: '会形成回退环',
      notAnthropic: '不是 Anthropic 分组',
      subscription: '是订阅分组',
      hasOwnInvalid: '自己设置了无效请求回退'
    },
    optionBlocked: '{name}（不可选：{reason}）'
  },

  accountsDrawer: {
    title: '{name} · 账号调度',
    empty: '该分组没有绑定账号',
    refresh: '刷新',
    col: { name: '账号', status: '状态', schedulable: '调度', priority: '优先级', concurrency: '并发', loadFactor: '负载系数', actions: '操作' },
    status: { active: '正常', inactive: '已停用', error: '异常' },
    schedulable: { on: '可调度', off: '已暂停' },
    providers: '在模型供应商中管理',
    edit: '编辑{field}',
    priorityHint: '数值越小越优先',
    loadFactorDefault: '默认',
    loadFactorHint: '留空沿用并发数',
    saved: '已保存{field}',
    saveFailed: '保存{field}失败',
    invalidInteger: '请输入 {min} 到 {max} 的整数',
    invalidLoadFactor: '请输入 1 到 {max} 的整数，留空清除'
  },

  scheduler: {
    title: 'OpenAI 调度器（全局）',
    edit: '在控制台修改',
    loadFailed: '读取全局参数失败',
    on: '开',
    off: '关',
    notReported: '—',
    flag: { enabled: '高级调度', sticky_weighted_enabled: '粘性加权', subscription_priority_enabled: '订阅优先' },
    number: {
      lb_top_k: '候选数 Top K',
      weight_priority: '优先级权重',
      weight_load: '负载权重',
      weight_queue: '排队权重',
      weight_error_rate: '错误率权重',
      weight_ttft: 'TTFT 权重',
      weight_reset: '重置时间权重',
      weight_quota_headroom: '额度余量权重',
      weight_upstream_cost: '上游成本权重',
      weight_previous_response: '上一响应权重',
      weight_session_sticky: '会话粘性权重'
    }
  }
}

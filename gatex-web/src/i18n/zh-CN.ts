export default {
  common: {
    loading: '加载中',
    confirm: '确定',
    cancel: '取消',
    close: '关闭',
    selectAll: '全选',
    selectOption: '请选择',
    searchPlaceholder: '搜索',
    search: '搜索',
    searchEllipsis: '搜索...',
    noOptionsFound: '无匹配选项',
    noData: '暂无数据',
    clearSelection: '清除选择',
    selectedOption: '选择项',
    closeDialog: '关闭对话框',
    closeNotification: '关闭通知',
    closeDrawer: '关闭抽屉',
    more: '更多'
  },
  empty: {
    noData: '暂无数据'
  },
  pagination: {
    label: '分页',
    showing: '显示',
    to: '至',
    of: '共',
    results: '条结果',
    page: '页',
    pageOf: '第 {page} / {total} 页',
    previous: '上一页',
    next: '下一页',
    perPage: '每页',
    goToPage: '跳转到第 {page} 页',
    jumpTo: '跳转页',
    jumpPlaceholder: '页码',
    jumpAction: '跳转'
  },
  dates: {
    today: '今天',
    last7Days: '近 7 天',
    last30Days: '近 30 天',
    thisMonth: '本月',
    startDate: '开始日期',
    endDate: '结束日期',
    apply: '应用',
    selectDateRange: '选择日期范围'
  },
  nav: {
    login: '登录',
    selectTeam: '选择团队',
    forbidden: '无权访问',
    notFound: '页面不存在',
    showcase: '组件展示',
    dashboard: '工作台',
    keys: 'API 密钥',
    usage: '用量',
    sectionTeam: '团队',
    teamMembers: '成员管理',
    teamTeams: '团队结构',
    teamUsage: '团队用量',
    sectionPlatform: '平台管理',
    platformAccounts: '模型供应商账号',
    platformGroups: '分组',
    platformChannels: '渠道',
    platformUsers: '用户',
    platformUsage: '用量',
    platformSettings: '系统设置'
  },
  role: {
    platform_admin: '平台管理员',
    team_admin: '团队管理员',
    team_member: '团队成员'
  },
  auth: {
    loginTitle: '登录 GateX',
    email: '邮箱',
    password: '密码',
    login: '登录',
    logout: '退出登录',
    changePassword: '修改密码',
    oldPassword: '当前密码',
    newPassword: '新密码',
    confirmPassword: '确认新密码',
    passwordMismatch: '两次输入的密码不一致',
    passwordTooShort: '密码长度需为 8 至 72 位',
    passwordChanged: '密码已修改',
    mustChangePassword: '首次登录需先修改密码',
    selectTeamTitle: '选择团队',
    selectTeamHint: '选择要进入的团队身份',
    totpRequired: '该账号已启用两步验证，请输入验证码',
    totpCode: '验证码',
    confirm: '确认',
    backToLogin: '返回登录',
    loginFailed: '登录失败',
    selectTeamFailed: '进入团队失败',
    totpInvalid: '验证码错误，请重试',
    cancel: '取消',
    noMemberships: '当前账号没有可用的团队',
    captchaRequired: '请先完成人机验证',
    captchaLoading: '正在加载人机验证…',
    captchaLoadFailed: '人机验证加载失败，请检查网络后重试',
    captchaUnsupported: '当前登录需要人机验证（{provider}），本页面暂不支持该验证方式，请联系管理员',
    lockedOut: '登录失败次数过多，该账号已被临时锁定，请稍后再试'
  },
  /** Keyed by the backend's machine code (`reason`, or the string `code` of upstream middleware). */
  apiError: {
    INVALID_CREDENTIALS: '邮箱或密码错误',
    GATEX_TOO_MANY_ATTEMPTS: '尝试次数过多，请稍后再试',
    GATEX_TOO_MANY_SESSIONS: '当前登录下的团队会话过多，请退出后重新登录',
    GATEX_SESSION_INVALID: '登录已失效，请重新登录',
    GATEX_MEMBER_NOT_FOUND: '该团队身份不存在或已被停用',
    GATEX_BACKEND_MODE: '系统处于后端模式，暂不支持团队登录',
    GATEX_UNAVAILABLE: '团队系统暂不可用，请稍后重试',
    GATEX_RETRY: '有其他操作同时在修改，本次未生效，请重试',
    GATEX_NOT_A_MEMBER: '当前身份不属于任何有效团队',
    GATEX_FORBIDDEN: '没有权限执行该操作',
    GATEX_IDENTITY_MISMATCH: '进入团队失败：服务返回的身份与所选团队不一致，请重试或重新登录',
    PASSWORD_CHANGE_REQUIRED: '请先修改密码',
    INVALID_OLD_PASSWORD: '当前密码错误',
    INVALID_PASSWORD: '新密码长度需为 8 至 72 字节',
    PASSWORD_UNCHANGED: '新密码不能与当前密码相同',
    TOTP_REQUIRED: '该账号已启用两步验证，请输入验证码',
    TOTP_INVALID: '验证码错误，请重试',
    TOTP_TOO_MANY_ATTEMPTS: '验证码尝试次数过多，请稍后再试',
    TURNSTILE_VERIFICATION_FAILED: '人机验证未通过，请重试',
    TENCENT_CAPTCHA_VERIFICATION_FAILED: '人机验证未通过，请重试',
    RATE_LIMITED: '请求过于频繁，请稍后再试',
    rateLimitedRetry: '请求过于频繁，请 {seconds} 秒后再试'
  },
  http: {
    networkError: '网络异常，请检查网络连接',
    sessionExpired: '会话已过期，请重新选择团队',
    sessionChanged: '登录状态已变化，请刷新页面',
    refreshUnavailable: '暂时无法刷新登录状态，请稍后重试',
    invalidResponse: '服务返回了无法识别的响应',
    requestFailed: '请求失败',
    unknownError: '未知错误'
  },
  shell: {
    openMenu: '打开菜单'
  },
  switcher: {
    switchTeam: '切换团队'
  },
  errors: {
    forbiddenTitle: '无权访问',
    forbiddenDesc: '当前身份没有访问该页面的权限',
    forbiddenFromConsole: '仅平台管理员可进入上游控制台',
    notFoundTitle: '页面不存在',
    notFoundDesc: '请检查地址是否正确',
    backHome: '返回工作台',
    underConstruction: '建设中',
    underConstructionDesc: '该功能正在开发，敬请期待'
  },
  dashboard: {
    welcome: '欢迎回来，{name}',
    currentTeam: '当前团队：{name}（{code}）',
    stat: {
      todayRequests: '今日请求数',
      todayTokens: '今日 Token',
      todayCost: '今日消耗',
      apiKeys: 'API 密钥（启用 / 总数）'
    },
    trend: {
      title: '近 7 天请求数',
      empty: '近 7 天暂无请求'
    },
    dayNote: '「今日」按服务器日期统计；列表中的时间按浏览器时区（{tz}）显示',
    recent: {
      title: '最近使用',
      viewAll: '查看全部',
      empty: '暂无使用记录',
      emptyDesc: '创建密钥并发起调用后，这里会显示最近使用的密钥'
    }
  },
  house: {
    page: { back: '返回' },
    filter: { reset: '重置', search: '搜索', expand: '更多筛选', collapse: '收起筛选' },
    copy: { copy: '复制', copied: '已复制', failed: '复制失败，请手动复制' },
    secret: { show: '显示密钥', hide: '隐藏密钥' },
    rowActions: { confirmTitle: '确认操作', confirmMessage: '此操作不可撤销，确定继续吗？' },
    list: {
      loadFailed: '加载失败',
      retry: '重试',
      noResults: '没有符合条件的结果',
      noResultsDesc: '请调整筛选条件后重试'
    },
    form: {
      unsavedTitle: '放弃未保存的修改？',
      unsavedMessage: '关闭后已填写的内容将丢失。',
      discard: '放弃修改',
      keepEditing: '继续编辑'
    }
  },
  keys: {
    scope: '管理当前团队身份下的 API 密钥',
    create: '新建密钥',
    noGroup: '未绑定分组',
    noGroupHint: '当前团队未授权任何分组，无法新建密钥',
    noGroupTitle: '暂无可用分组',
    noGroupDesc: '当前团队尚未授权任何分组，请联系团队管理员授权后再新建密钥',
    noGroupDescAdmin: '当前团队尚未获得任何分组授权，请先在团队的分组授权中配置，或联系平台管理员',
    groupsFailed: '分组加载失败：{message}',
    groupsFailedHint: '分组加载失败，暂时无法新建密钥',
    emptyTitle: '还没有 API 密钥',
    emptyDesc: '创建一个密钥，即可调用模型接口',
    unlimited: '不限额',
    neverExpires: '永不过期',
    neverUsed: '从未使用',
    col: {
      name: '名称',
      key: '密钥',
      group: '分组',
      status: '状态',
      usage: '用量 / 额度',
      expiresAt: '过期时间',
      lastUsedAt: '最近使用',
      createdAt: '创建时间',
      actions: '操作'
    },
    filter: {
      search: '搜索',
      searchPlaceholder: '名称或密钥',
      status: '状态',
      group: '分组',
      all: '全部'
    },
    status: {
      active: '正常',
      inactive: '已停用',
      quota_exhausted: '额度用尽',
      expired: '已过期'
    },
    action: { edit: '编辑', enable: '启用', disable: '停用', copy: '复制密钥', delete: '删除' },
    deleteTitle: '删除密钥',
    deleteMessage: '确定删除密钥「{name}」吗？使用该密钥的应用将立即失效，此操作不可撤销。',
    toast: {
      updated: '密钥已更新',
      enabled: '密钥已启用',
      disabled: '密钥已停用',
      deleted: '密钥已删除',
      saveFailed: '保存失败',
      actionFailed: '操作失败'
    },
    form: {
      createTitle: '新建 API 密钥',
      editTitle: '编辑 API 密钥',
      name: '名称',
      namePlaceholder: '例如：生产环境',
      nameRequired: '请输入名称',
      nameTooLong: '名称不能超过 100 个字符（& < > " \' 在服务端按多个字符计算）',
      group: '分组',
      groupPlaceholder: '选择分组',
      groupRequired: '请选择分组',
      quota: '额度（USD）',
      quotaHint: '留空或 0 表示不限额',
      numberInvalid: '请输入不小于 0 的数字',
      expires: '过期日期',
      expiresHint: '留空表示永不过期',
      expiresCreateHint: '密钥将在创建后 {days} 天到期，到期时刻约为创建时刻（不是当天 23:59）',
      expiresEditHint: '到期时间为所选日期当天 23:59:59（本地时间）',
      expiresPast: '过期日期需晚于今天',
      expiresPastEdit: '过期日期不能早于今天',
      advanced: '高级设置',
      ipWhitelist: 'IP 白名单',
      ipBlacklist: 'IP 黑名单',
      ipHint: '每行一个 IP 或 CIDR，留空表示不限制',
      rate5h: '5 小时限额（USD）',
      rate1d: '每日限额（USD）',
      rate7d: '7 天限额（USD）',
      rateHint: '速率限制为 0 表示不限制',
      save: '保存'
    },
    created: {
      title: '密钥已创建',
      warning: '请立即复制并妥善保存此密钥。列表中默认只显示末四位，请勿在聊天或代码仓库中明文分享。',
      copy: '复制密钥',
      done: '我已保存'
    }
  }
}

# 六项改动方案与负责人决定（2026-11-26）

来源：Fable 方案（2026-11-25，只读调查，AIStack 部分来自源码 `aistack-tcl`@`8ce9781de`，引用只抽查过限流执行点一处，用前请自行核实），负责人 2026-11-26 拍板。AIStack 路径相对 `/Users/qqz/work/ai-workspace/DIG/AIStack/aistack-tcl/`，GateX 路径相对仓库根。

## 负责人决定

| # | 问题 | 决定 |
|---|---|---|
| 1 | 高级控制台 | 全部藏起来：侧栏分区、页面里所有跳 `/console/` 的链接都去掉，服务端 `/console/` 默认关 |
| 2 | 藏起来后没入口的功能 | 补一个类似 AIStack 的「系统管理」，把少量需要的开关放进去 |
| 3 | 模型目录做到「发布」那一层 | 要做 |
| 4 | 公共分组 | 一个分组，参考 AIStack |
| 5 | 接入粒度 | 两种都支持，在模型供应商里清晰区分：私有化部署（一个模型）和接供应商（多个模型） |
| 6 | 高级调度默认开 | 是 |
| 7 | 限流形态 | 命名策略 + 绑定，和 AIStack 一致 |
| 8 | 人和 Key 都有限额 | 两者中先到限额的为准（即同时生效） |
| 9 | 一人多团队 | 各算各的（按成员行，即上游 user_id） |
| 10 | Token 越线那一次 | 放行（事后计数） |
| 11 | 调用明细后端筛选 | 需要 |
| 12 | 供应商表单（2026-11-26 23:18） | 私有化部署和接供应商都配优先级、权重（= 上游 `load_factor`），不配代理；接供应商两步：①连接 + 调度一屏 ②选模型后测试 |
| 13 | 限流策略页（2026-11-26 23:18） | 只有策略列表一页，在策略上绑定 / 解绑成员和 API Key（AIStack 单页 + 详情抽屉形态）。lead 补充：菜单只给平台管理员（接口如此）；原「成员限额」挪到「团队管理 → 成员」行操作 |
| 14 | 成员限额总览（2026-11-27 01:21） | 保留：在「团队管理」页签里恢复全团队成员限额表，成员行操作入口也保留 |
| 15 | 模型改为全员时的授权行（2026-11-27 01:21） | 保留；改回「仅授权成员」时原授权自动恢复，确认框提示恢复条数 |
| 16 | 接供应商读上游模型列表（2026-11-27 02:22） | 接供应商第 2 步和编辑时可「从上游获取」（上游 `/v1/models`，经 `FetchUpstreamSupportedModels`，不存账号，失败明确报错）；私有化部署不做：先知道模型名再填 base_url 和（伪）api_key |

## 进度（2026-11-26 12:40）

| 项 | 状态 | feat 上的提交 |
|---|---|---|
| 1 藏控制台 + 系统设置（决定 1、2） | 已合并，walkenv 走查过 | `0d53432f9`、`b12d0d7d7`、`3cc970557` |
| 5 高级调度默认开（决定 6） | 已合并（迁移 gatex_0007） | 同上 |
| 6 限流策略 RPM/TPM（决定 7–10） | 已合并；walkenv 实测成员 3 次/分钟第 4 次 429 | `9a8cb56a2`、`b0af4dc91`、`df5946afe` |
| 7 调用明细（决定 11） | 已合并；默认列在 1440/1764 宽不横向滚动 | `680ebfe17`…`ce1054c6a`、`09d35a186` |
| 3 模型目录 S1（表、草稿、管理页） | 已合并 | `d143110de`…`f2e883c2b` |
| 3 模型目录 S2（发布对账、公共网关） | 进行中（b-catalog，迁移 gatex_0010） | — |
| 4 供应商两种接入（S4） | 进行中（b-rate，迁移 gatex_0011） | — |
| 3 成员级授权 + 网关钩子（S3） | 等 S2 合并后开始 | — |
| 界面细节（下拉可读屏、空列表单按钮、弹层留在弹窗内） | 已合并 | `6079cca89`、`a4da0400d`、`26fae1899` |
| 决定 12 供应商表单再改（23:18） | 进行中（fe-prov2，`wip/prov-layout`） | — |
| 决定 13 限流策略页再改（23:18） | 进行中（fe-limits2，`wip/limits-layout`） | — |

已知：上游 `internal/service` 带 `-race` 有上游测试自身的数据竞争（与 GateX 无关，不带 `-race` 全过）；`handler/admin` 的 `TestGrokImportProbeFailureLogDoesNotIncludeErrorMessage` 并发跑偶发失败。

## 1. 屏蔽高级控制台和「高级运维」

- 侧栏分区 `gatex-web/src/navigation/menu.ts:109-125`；页面内另有约 13 处 `/console/` 链接（OpsView、RoutingView、SchedulerSettingsCard、GroupRoutingDrawer、ModelCatalogView、LimitsView、BillingView、FeatureFlagsCard、providers/labels.ts、ProviderFormDrawer）。用 `grep -rn "/console" gatex-web/src` 重新清点。
- 封上游登录不影响控制台：`/console/` 的壳由 `backend/internal/web/gatex_frontend.go:136-149` 提供，令牌与 GateX 会话共用。
- 服务端只能封壳，`/api/v1/admin/*` 封不了（GateX 原生页在用）。这是收口入口，不是安全边界。
- 做法：配置 `gatex.console`（默认关）→ `/console/*` 返回 404。GateX 界面里不提供任何控制台入口，即使打开配置也不显示，运维需要时手输地址（负责人「全部藏起来」）。初始化向导是独立的安装服务，不受此配置影响。
- 藏起来后没入口的：系统设置里的三个开关（模型广场、运维监控、成员看错误请求）、分组增删、渠道定价、兑换码、OAuth 账号。`PUT /admin/settings` 是整体写入，需要 GateX 按键写的小接口。

## 2. 系统管理（决定 2）

- 参考 AIStack 的系统管理页，放少量需要的开关。范围由实现前调查 AIStack 后列清单给负责人确认。

## 3. 模型目录（决定 3、4）

- AIStack：目录条目以 `public_model_code` 为主键，草稿/已发布/已下架（`backend/internal/modules/modelcatalog/model.go:10-12,64-79`）；每条绑定若干来源（供应商账号 + 该账号的模型），带价格和授权用户。表 `api_models`、`api_model_versions`、`api_model_sources`、`api_model_price_*`（迁移 `20260721100000000_add_api_model_catalog.sql`）。页面 `admin/api-models/page.tsx:238-346`。发布时整体对账到一个共享分组「公共按量」加一个渠道（`restrict_models`、`model_pricing`、`model_mapping`），并把来源账号拉进该分组（`modelcatalog/public_gateway.go:240-337`）。
- GateX 现状：`gatex-web/src/views/models/ModelCatalogView.vue` 是上游模型广场的只读视图，分组为主轴。
- **待设计的冲突**：GateX 的团队授权挂在分组上（`gatex_team_groups`）。改成一个公共分组后，团队对模型的授权要换一种落点。设计先行，负责人确认后再动手。

## 4. 模型供应商新建和编辑（决定 5）

- AIStack 抽屉「模型接入」（`admin/upstream-accounts/page.tsx:2901-3172`）：一行 = 一个账号 + 一个模型；供应商预设下拉（`:177-196`）；落到网关 `type=apikey`，`credentials{base_url, api_key, model_mapping}`（`modules/sub2api/account_service.go:2046-2135`）。
- GateX 现状 `gatex-web/src/views/platform/providers/ProviderFormDrawer.vue`：sub2api 账号表单原样。
- 方向：两种接入方式——私有化部署（一个模型）和接供应商（一个凭据多个模型），列表清晰区分。与第 3 项一起设计。

## 5. 路由策略：高级调度（决定 6）

- 「高级调度参数」= 路由页底部「OpenAI 调度器（全局）」卡（`routing/SchedulerSettingsCard.vue`、`i18n/routing-zh-CN.ts:109-130`）。
- 上游默认关（`backend/internal/service/setting_parse.go:932`，只有 `"true"` 才开）。
- 做法：去掉这张卡；GateX 启动时若 `openai_advanced_scheduler_enabled` 不存在则写入 `true`，不覆盖已有值。核实设置缓存是否需要刷新。

## 6. 限流策略 RPM/TPM（决定 7–10）

- 上游 v0.2.24：只有 RPM（`users.rpm_limit`、`groups.rpm_limit`、用户分组覆盖，`service/billing_cache_service.go:925-1002`），没有 TPM，没有按 Key 的 RPM；Key 上只有金额窗口（`service/api_key.go:51-58`）；简易模式下检查全跳过（`:748`）。
- AIStack：命名策略，请求规则和 Token 规则各最多 5 条 `{额度, 窗口秒}`；可绑 Key、用户/团队默认、全局默认，解析优先级「Key 自身 > 用户 > 团队 > 全局」（`modules/policydefaults/resolver.go:45-56`）；执行在其网关 `checkAPIKeyTrafficLimits`（`sub2api/backend/internal/service/billing_cache_service.go:729,836`），Redis 固定窗口 + Lua，Token 事后累加，Redis 故障放行。
- GateX 设计：表 `gatex_rate_policies`、`gatex_rate_bindings`（member / api_key）；钩子在 `billing_cache_service.go` 的 `checkRPM` 之前做请求数检查和 Token 预检，`gateway_usage_billing.go` 两处事后累加 Token；热路径用进程内缓存，不查库；Redis 故障放行。人和 Key 同时生效，先到先拒。
- 未核实：OpenAI WebSocket 会话是否每次请求都过检查。

## 7. 调用明细（决定 11）

- AIStack（`admin/call-details/page.tsx`）：页签「调用明细 / 错误请求」；筛选栏按宽度露出、其余进「更多筛选」，生效项高亮 + 计数徽标，点搜索才生效（`:252-281,541`）；时间到分秒带预设；Tokens 合一格、费用悬浮分项；列设置（显隐、拖动排序、列宽本地记忆）；行操作「详情」。
- GateX 现状：`usage/PlatformUsageFilterBar.vue`，`UsageRecordsTable.vue:64-75` 共 11 列。
- 现有接口可加（`backend/internal/handler/admin/usage_handler.go:76-189`）：分组、计费模式、请求类型、上下游模型不一致、排序；列：用户和团队、供应商账号、分组、首 Token、客户端 IP、上游模型。
- 要后端：团队、客户端 IP、分秒级时间、延迟或 Token 区间 → `internal/gatex/usage` 新平台级记录接口，复用团队记录的游标查询（`httpapi/handlers_usage.go:74-107`）。
- 做不了：状态码（`usage_logs` 没有，错误在 `ops_error_logs`，「错误请求」页签接现有错误列表）、内容合规、路由过程等 AIStack 网关字段。

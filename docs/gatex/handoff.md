# GateX 交接（2026-11-26 13:10，会话因内存吃紧重启前）

## ★★★★★★★★★ 12-05 云端（两个 PR，未合并、未部署）

任务书「仪表盘 / 运维监控四处修正 + 账号暂停 30 秒探活」，从 origin/main（含 `24b73cd5f`）开两个分支：

| 分支 | 内容 | PR |
|---|---|---|
| `claude/dash-ops-ui-fixes` | 第 1 项南向表分位列挪到成功率后、表头带分位；第 2 项实时在途高度固定（提醒改标签、两张表合成固定高度的页签区、骨架屏和出错同高，mock 加 `?mock_live=busy` / `stuck`）；第 4 项运维指标格两行七格、输出速度单独一格、格内纵向居中；第 6 项实时在途只留在运维监控、不受开关控制，仪表盘南向表仍读 `live?latency=0` | https://github.com/zxcrf/GateX/pull/14 |
| `claude/account-probe-recovery` | 第 5 项：`internal/gatex/pauseprobe` worker，过载、临时不可调度（规则、流超时、健康熔断、传输错误）、没带重置时间的 429、上游故障的模型级限流暂停满 30 秒后用账号测试探活，成功只清那一类，失败 30 秒后再试、不延长；上游窗口、错误、手动暂停、额度用尽、混合暂停不探测；Provider 悬浮提示加「最近探测 … · 下次 …」。上游改动两处（`service/gatex_pause_probe.go`、`ratelimit_service.go` 一行），都已登记 tripwire。没有迁移 | https://github.com/zxcrf/GateX/pull/13 |

**验证**（云端）：
- 前端两个分支都过了 `pnpm typecheck`、`pnpm lint:check`、`pnpm exec vitest run --maxWorkers=2 --minWorkers=1`（138 个文件，UI 分支 2462 个、探测分支 2455 个测试全过）。单独写 `--maxWorkers=2` 时，vitest 2.1.9 在 4 核机器上会报 minThreads / maxThreads 冲突，所以要加 `--minWorkers=1`。
- 后端：
  - `go build ./...`、`go vet -tags integration ./internal/gatex/...` 通过；
  - `go test -tags unit ./internal/gatex/... ./internal/service/`：9533 个顶层测试通过，tripwire 全过；只有 `TestValidateCreateParams_CheckModeMatrix` 失败（main 上同样失败，与本次无关）；
  - GateX 全部集成测试串行通过，只有 `TestModelGrantsScopeAndPassingOn` 偶发失败：撤销后快照还没重载完，`secret-x` 仍在白名单里。干净的 main 上跑 10 次也失败 1 次，与本次无关，没修。
- 浏览器测量表和端到端时间线在各 PR 里。端到端：真实二进制 + PG + Redis + 假 OpenAI 上游，529 后 34.6 秒恢复（以前 10 分钟）；上游持续 529 时，第一次探测失败，30 秒后第二次探测成功，`overload_until` 期间不变。

**没做完 / 要负责人定**：
- 探测没有开关，也没有按平台或账号排除；Grok 不探测。
- 兜底 429 和 Bedrock 的默认冷却只有 5 秒，探测赶不上。
- 探测遇到 401/403 会把账号置为 error（上游账号测试的原有行为）。
- 悬浮提示是原生 `title`，截图复核要用真实在暂停中的账号。
- 详见 `followups.md`「2026-12-05 暂态暂停的探测恢复」。

**云端环境备注**：
- 后台起的 `dockerd` 受后台命令时限约束（默认 30 分钟），到点被停时，正在跑的集成测试会成片失败（这次 `teamsvc` 就是这样，重跑全过）。起 `dockerd` 时把时限设到最长（2 小时）。
- `golangci-lint` 是用 go1.25 编的，加载不了 go 1.27.4 的模块，没跑。

## ★★★★★★★★ 12-04 九项改动（本地 main，未推送 GitHub；12-04 17:16 应用户要求以 `bb85073f2` 部署到公网预览；以本节为准）

用户 12-04 01:34 提的九项都已合入本地 main（`--no-ff`，每个切片先在分支上过独立评审、修复、复验）：

| 项 | 内容 | 分支 |
|---|---|---|
| 1 | 错误分布卡（仪表盘与运维页共用）：七类互斥 + 「回答开始后失败」、白话原因、429/529 单列、对账上游概览；接口 `GET /gatex/admin/dashboard/error-summary`（删了 error-days） | `wip/error-reasons` |
| 2 | 仪表盘窗口精确到小时（近 1 / 6 小时、起止到整点），粒度 分钟 / 小时 / 天（分钟 ≤24h，小时 ≤7 天）；GateX 自己的 `usage-trend`；南向时间条服务端合并（`bar_cells`） | `wip/dash-minute` |
| 3、8 | 实时在途重做、滚动空白修复（第一阶段）；第二阶段整页排版（发丝线分格、筛选条吸顶、错误配色定稿），见 `docs/gatex/design/dashboard-ops-visual.md` 第 8 节 | `wip/design-live`、`wip/design-polish` |
| 4、6、7 | 恢复「总 Token 与 TTFT」、上游切换改名、调用明细耗时合并列 + 输出速率 | `wip/dash-misc` |
| 5 | 并发 / 排队下钻 平台 → 分组 → 目录模型 → Provider；`GET /gatex/admin/catalog/serving`；live 带分组（`/dashboard/live?group_id=&latency=0`） | `wip/ops-conc-models` |
| 9 | 模型目录「映射」（老网关名 → 标准模型）：迁移 `gatex_0024_model_aliases.sql`、广场两层显示与「标准/兼容」筛选、调用明细按标准模型含映射调用；两轮安全评审后的修法见 `models-catalog-design.md` §2a | `wip/catalog-alias` |

**预览部署（已做，12-04 17:16）**：备份 `/opt/gatex-preview/backup-d51c55e22-20261204.dump`；部署前目录 3 个模型都是 access=all，收紧的变体规则不剔除任何模型；部署后 0024 已应用、`applied_rev = desired_rev = 11`、无 `last_error`，真实流量照常成功。

**以后再部署到别的库时，部署前必须做**：
1. 预览库先 `pg_dump`（有迁移 0024）。
2. 用只读扫描确认冲突规则收紧后没有模型会被撤下：`cd backend && GATEX_SCAN_DATABASE_URL='postgres://…/库名?sslmode=disable' go test -tags gatexscan -count=1 -run TestScanVariantConflicts -v ./internal/gatex/catalog/`（本地预览副本 11-30 快照已 PASS）。
3. 0024 合入 main 后不能再改；跑过分支早期版本 0024 的本地实证库（`gatex_alias_proof*`）不能再用。

**行为变化要告诉使用方**：公共分组上没登记的写法（大小写不同、`-thinking`、推理强度后缀、Claude 短名对带日期编码）一律 404 `model_not_found`（以前多为 503/400，同样调不通）；需要的写法由管理员登记成映射。公共分组不再接受 `/antigravity/*` 和 `/v1beta/cachedContents*`。

**遗留（已记 followups）**：运维页筛选栏选了平台后分组下拉不列 gatex-public；`model_providers.go` 的「已恢复」计数仍含流内失败；映射状态在路由写到一半失败时显示「生效中」（调用已失败即关闭）；多副本定价缓存毫秒级滞后；下钻页没单独排版。

**工作方式变化**：12-04 16:14 用户说「不要开 subagent 了，这轮做完后全部由你来接管」——之后不再派子代理，主会话自己实现、评审、验证。

## ★★★★★★★ 12-02 / 12-03（云端会话）

- **12-03 审计结果自动清理**（已按用户要求以 `--no-ff` 合入 main）：审计设置加「审计记录保留」（`keep_days`，默认 365）和「请求号保留」（`keep_request_days`，默认 90，≤ 前者），按任务时间范围的结束算；worker 每小时（`cleanEvery`，调用日志关闭时也跑）先分批删过期任务的请求号并记 `requests_purged_at`（迁移 `gatex_0020_audit_cleanup.sql`），再删过期且请求号已删完的任务（来源级联删除）；排队中/进行中不删。写设置时不带这两项则保留原值（旧前端不会把它们清零）。结果抽屉在请求号已清理时说明、不再给调用明细链接。
- **12-03 调用明细按审计结论筛选**（已按用户要求以 `--no-ff` 合入 main）：审计时把候选来源的全部请求号存进 `gatex_audit_requests`（迁移 `gatex_0019_audit_requests.sql`，`client:` 形式）；`GET /admin/usage-records` 加 `audit_verdict=farming|suspicious|flagged`（时间范围内任何一次审计判为该结论、未标已知业务的来源的调用，按 request_id 半连接，计划仍走 created_at 索引）；前台调用明细「审计结论」筛选（地址参数 `audit`），审计结果抽屉加「在调用明细中查看刷量和可疑来源的全部调用」。请求号表没有自动清理，见 `audit-tokenmaxxing.md` 第 6 节。
- **12-03 用户要求「审计也合并到 main」**：分支 `claude/compassionate-wozniak-hxjcwx`（已包含 main `aa90c89`）以 `--no-ff` 合入 main，合并后的代码与该分支完全一致，验证结果沿用分支上的。
- **12-03 审计产品化（已合入 main）**：系统 →「用量审计」（`/platform/usage-audit`，平台管理员）：审计设置（私有化模型、抽样与阈值、每日自动审计）、发起审计 / 进度 / 取消、结果抽屉（结论、信号、理由、样本链到调用明细、重新复核、标记已知业务）、已知业务列表。后端 `internal/gatex/audit` + `reqlog.ScanDocs` + 迁移 `gatex_0018_usage_audit.sql`，详见 `docs/gatex/audit-tokenmaxxing.md` 第 6 节。独立评审后修了：ES 排序加 `unmapped_type`（别的管道建的索引缺字段不再整页失败）；截断改为精确判断（读满上限后再探一条）；是否复核以执行时的设置为准并记在任务上，复核失败单独计数（`review_errors`），不算已复核；心跳超时按数据库时钟判断，被判超时的任务原实例不能再写回结果（`errLost`）；已保存的模型 Key 只发给保存时的协议+主机，地址换主机就不带过去（测试模型同规则，清除 Key 时测试也不带）；推理模型的 `<think>` 被忽略、取最后一个带 verdict 的 JSON，回答上限 2048 Token；前台离开页面后不再轮询、已知业务列表只认最后一次读取、日期按日历天加减。**还没在真实 ES 和真实私有化模型上跑过。**
- **12-03 用户要求「除了审查（刷 Token 审计），合并到 main；审计要产品化、能在前台操作」**：下面 1、2、3、5、6 项（以及评审修复）逐个 cherry-pick 到 main 再 `--no-ff` 合并，第 4 项审计（方案文档、验证脚本）不进 main，留在分支 `claude/compassionate-wozniak-hxjcwx` 上继续做成平台管理员页面。

- **PR #5 已合并**：main = `cf3611e`（先把 main merge 进 `feature/user-concurrency`，提交 `03a6259`；没有文本冲突；`gatex_0017` 与 main 的 `gatex_0016` 不冲突）。
- 12-02 的改动按用户 6 个问题逐项（未部署）：
  1. **运维监控 → 告警事件 →「告警设置」抽屉**：告警规则增删改、启停（上游 `/admin/ops/alert-rules`），14 种指标与上游控制台一致，分组指标必须选分组，CPU/内存/排队不带分组，编辑时保留表单里没有的 filters（如 platform）。邮件通知（上游 `/admin/ops/email-notification/config` 只改 alert 部分）：开关、收件人、最低级别（全部 / P0 与 P1 / 仅 P0，对应上游 `''` / `warning` / `critical`；存的是 `info` 时显示为全部，二者等价）、每小时上限。没配 SMTP 时抽屉里提示并链到系统设置。
     - **系统设置新增「邮件服务器（SMTP）」卡**：GateX 新接口 `GET/PUT /gatex/admin/smtp`（`syssettings/smtp.go`，只写 `smtp_*` 键，密码只写不读，返回 `password_set`；审计中间件会把含 password 的键打码）；测试连接 / 发送测试邮件用上游 `/admin/settings/test-smtp`、`/send-test-email`，按表单当前内容测试，密码留空则用已存的。
  2. **ES 调用日志索引改名** `gatex-body-log-{yyyy.mm}`（模板名 `gatex-body-log`）。没显式设 `index_pattern` 的部署：旧名 `sub2api-gateway-body-log-*` 仍可读（调用明细详情）、仍按保留期清理，但不再写入；显式设了就只用设的名字。**公网预览升级时**：如果 compose 里设过 `GATEX_REQUEST_LOG_INDEX_PATTERN`，名字不会变；旧模板 `gatex-sub2api-gateway-body-log` 留在集群里无害，可手动删。
  3. **按用户的 TTFT/TPOT**：团队仪表盘成员表加「首 Token P50 / P90、TPOT P50」（团队用量接口每个成员带 `latency`）；全平台仪表盘的 Top 10 改为「用户用量」全量分页表（每页 10，`users-ranking` 加 `offset`、返回 `total_users`），同样三列，新增「按首 Token 延迟」排序（P90 降序，无流式样本的排最后）。口径与区间 TTFT/TPOT 卡一致，延迟跟随模型/Key/分组筛选。
  4. **刷 Token 审计**（用户要求先不考虑「真实用户在老网关」）：先留在分支 `claude/compassionate-wozniak-hxjcwx` 上产品化，12-03 稍后按用户要求合入 main。用户说明：平台只发了一个 API Key，真实用户在老 AI 网关里——以后要把老网关的用户标识透传过来才能落到人。
  5. **调用明细去掉统计卡片**（我的 / 团队；全平台本来就没有），「延迟」列改名「总耗时」，「首 Token 延迟」「总耗时」表头带说明；详情抽屉、CSV、筛选里的「首字耗时」统一为「首 Token 延迟」。
  6. **全平台仪表盘「总 Token 与 TTFT 趋势」改为「首 Token 延迟与 Prefill 输入」**：左轴 TTFT P50 / P90，右轴同批请求的平均 Prefill 输入（= 未缓存输入 + 缓存写入，不含缓存命中，用户说的「Prefill Only 的 ISL」按此理解，**待用户确认**）。`latency-trend` 每桶新增 `ttft_p50_ms`、`ttft_p90_ms`、`prefill_input_avg`；图只读 GateX 的延迟趋势，上游 trend 失败不影响它。
- 独立评审一轮，应修项已改：显式 `gatex-` 开头的索引名沿用旧模板名（否则 ES 拒绝同优先级重叠模板、日志全丢）；告警设置里上游控制台建的代理过期规则可以保存。
- 复验：go build、vet（unit+integration）、gatex 与 setup 单测全过；gatex 全部 16 个包集成测试串行全过（testcontainers PG，无跳过）；vue-tsc、lint、vitest 全过。已知：DashboardSouth.spec 仍会在高负载下偶发失败（空闲时分支与 main 交替各跑 3 次全过）。
- 云端环境备注：容器里 Docker 守护进程默认没起，手动 `dockerd &` 后 testcontainers 可用（拉 `postgres:17-alpine`）；Go 会自动下载 go.mod 要求的 1.27.4。

## ★★★★★★ 11-30 15:00

- **12-01 01:15 补记**：
  - 用户要求 → main 快进到 `63d00c402` 并推送，本地检出改为 main（本地 feat 分支还在，与 main 同一提交）。
  - 公网预览已部署 `63d00c402`。部署前备份 `/opt/gatex-preview/backup-52870b182-20261201.dump`（123 张表）。没有迁移；部署后健康检查 200，日志无错误，真实调用照常记录。
  - 首屏 HTML 的 `<title>` 由上游按 `site_name` 改写成「Sub2API - AI API Gateway」，前端路由加载后才变成「页面 · AIStack」（`backend/internal/web/embed_on.go:278`）。改不改待用户定。

- **12-01 00:55 补记**：用户要求「页面上都改」→ 合并 `wip/brand-aistack`，本地 feat，未推送。
  - 改成 AIStack 的：标签标题（含每页「· AIStack」后缀）、登录页文案、系统设置/对账说明、审计动作名、组件展示页、模型目录同名冲突的报错。
  - 模型目录页不再显示公共分组上带 `[gatex:public-gateway]` 或旧措辞的内部说明。
  - 用户要求删除远端旧分支 `origin/feat/gatex-team-foundation`，已删；本地 feat 不再跟踪远端。
  - 未改（待用户定）：上游公共分组名 `gatex-public` 会出现在套餐列、Key 分组选择、模型目录分组标题。要改得做后端：原地改名、id 不变、按旧名兼容，部署时会动预览数据。
  - 偶发测试：DashboardSouth.spec 在全量负载下偶发 `expected null to be truthy`，两次是不同用例，单独跑全过。

- **12-01 00:10 补记**：
  - 团队范围调用明细缺「错误请求」页签（v1 规划漏列，不是回归），按用户要求记为 issue #3（字段范围、不受成员开关控制已定），未开工。
  - 本地分支已清理：只剩 feat 和 main（main 快进到 origin/main），删了 44 个 wip/演练分支和对应工作树。其中 3 个带独有提交的废弃分支：`rehearsal/merge-upstream-main-328db26f4` `2adc62b19`、`wip/catalog-s3` `2425afa26`、`wip/s0-spike` `3d7c7ce7f`。远端分支没动。
  - Logo 改为 AIStack：图标用 AIStack 的 favicon.png，文字用文本写「AIStack」，不用 AIStack 自带的 Logo 图（那张图写的是「AI Stack」，有空格）；侧边栏、登录页、favicon 都换了，删了 logo.svg。页面标题和「登录 GateX」文案没改。合并于 feat，未推送。

- **18:40 补记**：用户要求仪表盘的「输入」改为含缓存（联网搜索/缓存存储附加费暂不做，用户说是小概率）→ 合并 `wip/dash-input`（`74190dd47`），只在本地 feat，未推送、未部署。
  - 所有仪表盘的「输入」= 未缓存输入 + 缓存命中 + 缓存写入，同调用明细。这推翻了原先照 AIStack 的「输入不含缓存」，`dashboardMetrics.ts` 头注释有记录。
  - 改到的地方：
    - 区间卡分项只剩 输入 + 输出（= 合计），缓存卡写「缓存命中 X · 输入 Y」。
    - Token 趋势与下钻趋势的输入线画总输入；「缓存读取」改称「缓存命中」。
    - 个人仪表盘 Token 卡；下钻「输入 Token」卡。
    - 南向标签「输入(含缓存读)」改为「输入」；后端 prompt_tokens 本来就是总输入。
    - 团队仪表盘成员表：输入 Token 改为总输入，「缓存 Token」列换成「缓存命中率」。
  - 命中率统一用 `components/house/format.ts` 的 `formatHitRate`：恰好为 0 或 100 时才显示 0% / 100%，其余夹在 0.1%–99.9%。用到的地方：仪表盘卡片、趋势提示、环比提示里的上期值、调用明细。
  - 复验：vue-tsc、lint、vitest 127 文件 2210 全过；独立评审两轮，应修项都已改。
  - 没改：模型价格页仍写「缓存读取」；南向命中率 `pctText` 低端仍显示 0.0%。
  - 已知：GxDataTable 排序把空值（无输入的命中率）在降序时排最前。

- **17:25 补记**：用户确认 → main 推到 `52870b182` 并部署公网预览（部署前备份 `backup-42d51573b-20261130.dump`）；deepseek-v4.1-flash-1017 缓存价按用户要求经模型目录对调并发布（命中 $0.02/M、写入 0），部署后新调用的缓存命中已计费、费用分项加得平。旧调用不重算。
- **17:00 补记**：调用明细 Tokens 照用户的 newapi 设计显示缓存——第一行 `↑总输入 ↓输出`（usage_logs.input_tokens 不含缓存，已逐条核对后端各写入路径；总输入 = 输入 + 缓存命中 + 缓存写入），有缓存时加小条和「缓存 x% · 写入 n」，ⓘ 明细；抽屉加总输入/缓存命中率，「输入」改称「未缓存输入」；CSV 列 总输入/未缓存输入/缓存写入/缓存命中/输出（列位置变了）。后端 `wip/cost-image`：团队/全平台/详情返回 image_input/output_tokens/cost，费用各项与标准费用对得上（预览副本 1669 行带截图的调用原来对不上）。公共 GxTooltip 的键盘打开试过后撤回（会连带关掉弹窗），记在 followups。
  - 待用户决定：`channel_model_pricing` id 4（deepseek-v4.1-flash-1017）缓存命中价 0、缓存写入价 2e-8，疑似填反，6.89 亿缓存命中 token 按 $0 计费（公网预览同样）。
  - 未做：~~仪表盘的「输入」仍是未缓存数、命中率用 toFixed(1)~~（18:40 已改）；联网搜索/缓存存储附加费没有分项（用户 18:01：暂不改）；PlatformUsage「error type is on hover」测试负载下偶发失败。

- **15:40 补记**：用户要求平台所有记录时间精确到秒 → 公共 `formatDateTime` 改成 `YYYY-MM-DD HH:mm:ss`（约 30 处跟着变；图表横轴、datetime-local 输入、「更新于」时钟保持分钟），顺手修了 PlatformUsage.spec 两条会被 `vi.waitFor` 推进假时钟的偶发测试（合并 `wip/time-seconds`）。vitest 2191、vue-tsc、lint 过；评审无应修项。**main 已快进到 `42d51573b` 并推送，公网预览已部署 `42d51573b`**（部署前库备份 `/opt/gatex-preview/backup-6cfa41570-20261130.dump`，`gatex_0016` 已应用，部署后真实请求已带响应 ID）。本地 walkenv/预览副本仍是 `2aab93bbb`（只差前端时间格式）。
- **公网预览曾部署 main `6cfa41570` + ES**（11-30 11:00，compose 新增 es 服务，部署前库备份 `/opt/gatex-preview/backup-a6ec75968-20261130.dump`，详见 `GateX-preview-deploy/README.md`）。
- **调用明细对齐 AIStack，已合入 feat（只在本地，未推送，未部署）**，HEAD 为本节提交：
  - `wip/usage-list-align`（前端，12a2e5d95..39d065117）：全平台 18 列按 AIStack 顺序（时间｜请求 ID｜响应 ID｜API Key｜模型｜模型供应商｜套餐｜计费类型｜用户名称｜团队名称｜客户 IP｜状态码｜流式请求｜首 Token 延迟｜延迟｜Tokens｜费用｜操作），团队范围去掉模型供应商；第一行筛选 时间/请求 ID/响应 ID（部分匹配）/API Key，更多筛选浮层；分页「共 N 条」；详情每段最多渲染 1 MB；我的列表经 `GET /api/v1/gatex/team/me/usage-extras` 补响应 ID/状态码；列设置存储升到 v3（v2 只迁隐藏列和列宽）；手机宽度的范围切换修好。
  - `wip/reqlog-respid`（后端，f56108c17..74e8bf370）：请求体上限默认 20 MB（AIStack `max_entry_mb`），硬上限 32 MB，单文档编码上限 90 MB；采集预算 256 MB + 写入独立编码预算；单文档被 ES 413/429 或中途断连时去正文重发一次；读取有预算、每人 2 个、写出全局上限，满了 503 `GATEX_REQUEST_LOG_BUSY`；响应 ID 从写给客户端的字节里取（移植 AIStack），存 ES 和新表 `gatex_response_ids`（迁移 `gatex_0016_response_ids.sql`，pg_trgm 部分匹配，随 usage_logs 寿命清理），状态码只记真实写出的；请求 ID 筛选匹配 原值 或 `client:`+原值；全平台列表支持 `stream`。响应 ID/状态码只在开着 gatex.request_log 时记录。
  - 不做：AIStack 的合规五列、是否有附件、订购类型、路由过程；不存 Authorization（AIStack 会存）。
- 复验（合并后）：vue-tsc、lint、vitest 124 文件 2187 全过；go build、gatex/server 单测、tripwire 过；gatex 集成 9 包串行全过（`scratchpad/feat-integration-2aab93bbb.log`）。两块各经独立评审，修复逐条复核。walkenv 实测：30 个请求 27 个有响应 ID（3 个 502 没有）；响应 ID 部分匹配、请求 ID 裸 uuid 都能查到；1.5 MB 请求体完整存进 ES 未截断，抽屉只渲染 1 MB。
- 本地 walkenv 28090、预览副本 28190 都是本节合并版本（旧二进制 `sub2api.38d389fd4`）。

## ★★★★★ 11-30 10:40 补记

- **11-30 应用户要求，main 快进到本节提交并推送到 origin**：main 现在包含 AIStack 对齐两块和 ES 请求体，feat 与 main 同一提交。`claude/confident-pasteur-agix2x` 已是 main 的祖先，那边以后从 main 合即可。
- **ES 请求体合入 feat**（`38d389fd4`）：来自远端分支 `claude/confident-pasteur-agix2x` 的 `9665b8672`、`380468d86`（按 AIStack 格式把请求/回复体写 Elasticsearch，月索引 `sub2api-gateway-body-log-{yyyy.mm}`，系统设置「日志清理」保留期，迁移 `gatex_0015_request_log_retention.sql`）。合入前这两个提交不在 main 上，也没有 PR。
- 合并方式：该分支带着 PR #1/#2 压缩前的原始历史，直接 merge 会找到过旧的共同祖先，在用户管理文件上误报冲突。做法是 `merge -s ours` 记下祖先关系，再把 `origin/main..380468d86` 的差异（56 个文件）三方打上；核对过：结果相对分支的差异 = feat 相对 main 的差异（62 文件 +1928/−403）。以后再合这个分支只会带进新提交。
- 复验：go build；gatex 与 service 单测（`-tags unit`）全过；请求体与保留期集成测试（`-tags integration -run "RequestBody|RequestLog|ErrorRecordBody"`）过；vue-tsc、lint、vitest 2148 全过。
- walkenv 加了 ES：容器 `gatex-walk-es`（127.0.0.1:28920，单节点，副本 0），`run-backend.sh` 默认打开 request_log，`up.sh`/`down.sh` 管理容器。实测 20 个请求 → 20 条文档；调用明细详情里有请求头/请求体/返回头/拼接回复/原始 SSE。28190 预览副本未开 ES（里面是真实上游账号，不在本地造流量）。两边二进制都是 `38d389fd4`（旧的留在 `sub2api.138b49e91`）。

## ★★★★★ 11-30 02:00

- **main 已合入 feat**（`b4b36cea4`）：远端 main 的 #1（整站按 AIStack 前端重绘）、#2（用户管理充值/扣减/余额记录，迁移 `gatex_0014_ledger_deduct.sql`）。feat 原有的 `a6ec75968`（管理员行公开分组）不在 main 上。
- **AIStack 对齐两块已合入 feat**，HEAD `138b49e91`，只在本地：
  - `wip/ui-list-toolbar`：列表工具栏一行（字段 → 重置/更多/搜索紧随 → 页面按钮在 `QueryFilter #extra` 靠右，窄屏时按钮留右上、重置/搜索换行）；用户管理 4 张 `MetricCard` 统计卡、用户（头像+名字，无名字取邮箱 @ 前）/联系方式列；`GxStatusBadge` 全局改 AIStack 胶囊（warning/danger 文字用 -700，比 AIStack 深一档，为 AA 对比度），角色、待改密等状态类标签也用胶囊。
  - `wip/ui-dash-compare`：仪表盘时间栏（今日/昨日/近 7 天/近 30 天、‹ ›、只到天的日期、按小时/按天）；默认「今日」；地址里带 `range=today|yesterday|7d|14d|30d|month|lastmonth|24h`，到今天为止的自定义窗口只写 start；区间卡比较文案（较昨日同期/较前一日/较上期同期/较上期，环比 -）；坐标轴刻度移植 recharts-scale `getNiceTickValues([0,max],5)`，吞吐与计数轴原始数值。
  - 线上 AIStack（http://36.103.247.165:9001/token）比本机 `aistack-master` 源码新：时间栏和比较文案只在线上，以线上为准。
- 复验：合并后 vue-tsc、lint、vitest 120 文件 2110 用例全过；两块各经独立评审，修复逐条复核。已知未改：「系统角色」列（人员列表接口没有平台管理员字段，要后端加）；打开的自定义窗口超过 93 天后 F5 回到今日（刷新会裁剪）；有夏令时的时区里 93 天边界可能多一小时。
- 本地环境都换成 `138b49e91`：walkenv 28090（旧二进制 `sub2api.b4b36cea4`）；预览数据本地副本 28190（库 `gatex_preview`，见 `GateX-walkenv-backup/snap/README.md`）。公网预览实例仍是 `a6ec75968`，未更新。

## ★★★★ 11-27 02:58

- **feat HEAD `9f8262eb4`**（本节提交之前）：决定 16「从上游获取」已合入（`dc26525a5`、`2ebcf19ff`、`9f8262eb4`，来自 `wip/prov-discover`）。接口 `POST /api/v1/gatex/admin/providers/discover-models`，传 `{platform, base_url, api_key}`（不存账号）或 `{account_id}`（已保存的供应商）；私有化部署账号返回 400 `GATEX_PROVIDER_INVALID`（field=account_id），无 gatex_providers 行 404。经上游 `FetchUpstreamSupportedModels`，20 秒超时。`cmd/server/wire_gen.go` 是手改的（`ProvideModule` 多一个 `accountTest` 参数，挪到 accountTestService 之后），以后能联网跑 wire 时重新生成核对。
- 复验：go build、tripwire、gatex 单测、vue-tsc、vitest 110 文件 1849 用例全过；feat 串行集成 8 包全过（`scratchpad/feat-integration-9f8262eb4.log`）。
- walkenv 已换成 `9f8262eb4`（旧二进制 `sub2api.3f0e11ca1`）：接口实测 正常 200 三个模型 / 不通 502 / 缺 key 400 / 未知账号 404 / 已保存供应商 200 / 已保存私有化部署 400；审计表里 `api_key` 存为 `***`；界面上编辑 DeepSeek →「从上游获取」→ 勾选 → 加一行（未保存）；私有化部署编辑抽屉没有获取入口。脚本 `scratchpad/walk/disc.mjs`。
- 公网预览实例已更新到 `9f8262eb4`（02:57），https://159.195.233.148:38443/ 首页 200，新接口未登录 401。数据保留。stage.sh 现在会自动带上 Caddyfile。
- 未做：用 TokenGo 真实 Key 拉一次（Key 要用户在界面里自己填，不入任何文件）。预览实例 `security.url_allowlist.enabled=false`（上游默认），获取接口仅平台管理员可用，内网地址不拦。
- 小问题仍待派：目录「不能发布」提示不读 `data.field`；`catalog.HealthOf` 不看是否供应商账号。S5 未开始。

## ★★★ 11-27 02:15

- **feat HEAD `3f0e11ca1`**（本节提交之前）：S3 成员级模型授权已合入（`b71e66b0d`..`3f0e11ca1`，两份评审 A–O 全修，迁移 0012、0013，上游 `users` 表加了语句级触发器，只监听 status/deleted_at）；决定 12 供应商表单、13 限流策略单页、14 成员限额总览（`384a50039`）、15 改回授权时恢复原授权。复验：go build、tripwire、vue-tsc、vitest 110 文件 1844 用例全过；feat 串行集成 8 包全过（`scratchpad/feat-integration-3f0e11ca1.log`）。
- **walkenv 已换成 `3f0e11ca1`**（旧二进制留为 `sub2api.c538bcaf5`）：供应商两步表单、限流策略单页+详情抽屉、成员限额页签、模型授权端到端都走过：`deepseek-chat` 设为仅授权并重新发布，兜底白名单仍是 `gatex:none`；未授权 frank 404 → 授权后 200；erin 404。截图 `walk2-*.webp`。
- **公网预览实例**：**https://159.195.233.148:38443/**（自签证书；明文 38090 经本机 v2rayN 的 HTTP 转发会出 503，用户 02:15 碰到，已加 Caddy TLS 前置解决）（netcup，token-go 公网机），compose 项目 `gatex-preview` 在 `/opt/gatex-preview`，只开 38090，PG/Redis 无主机端口。管理员账号在 `/Users/qqz/work/ai-workspace/DIG/GateX-preview-deploy/admin-credentials.txt`（不入库）。运维与更新步骤见同目录 `README.md`。本机 v2rayN 转发明文 HTTP 不稳（并发 13/30 出错，直连 0/30），浏览器要对这个 IP 直连。
- 没有代理在跑任务；impl-s3、fe-prov2、fe-limits2、s3-review、s3-sec 都已交付、空闲。
- 小问题待派（上次走查发现）：目录「不能发布」提示不读 `data.field`；`catalog.HealthOf` 不看是否供应商账号。

## ★★ 22:35 重启后

- **环境恢复**：本机 PG17 因重启残留 `postmaster.pid`（PID 1199 已被 Safari 进程占用）起不来，删锁后 `brew services restart postgresql@17` 正常；Docker Desktop 已启动。walkenv 直接在备份目录 `/Users/qqz/work/ai-workspace/DIG/GateX-walkenv-backup/` 里跑（脚本用相对路径），后端是 `c538bcaf5` 构建。
- **walkenv 走查补完（c538bcaf5）**：frank 在公共分组 9 建 Key 10；调 `deepseek-chat` 200，用量行按目录价计费正确（18×0.27 + 24×1.1 = 31.26 微美元，倍率 1）；未发布的 `deepseek-reasoner` 404；UI 下架 `deepseek-chat` 后立即 404，账号 8 退出分组 9、白名单回到 `gatex:none`、`applied_rev = desired_rev = 2`、供应商映射未动。截图 `catalog-walk-delisted.webp`。探测脚本 `scratchpad/walk/pub.mjs`（本会话 scratchpad）。
- **`gpt-4o-mini` 疑点结论**：接口返回 `GATEX_MODEL_NOT_PUBLISHABLE`，`data.field = prices.cache_read_price`（缺缓存读价）。后端先查价格后查来源，价格补齐后才会报 `GATEX_MODEL_ACCOUNT_NOT_PROVIDER`，后端正确。两个小问题待 S3 合并后派修（与 S3 改的文件重叠）：①前端「不能发布」提示没用 `data.field`，看不出缺哪项；②`catalog.HealthOf` 不看是否供应商账号，非供应商来源也显示「1/1 可用」。
- **00:45 更新**：feat HEAD `98156a213`，新合入决定 12 供应商表单（`ef814936b`、`31209fb39`）和决定 13 限流策略单页（`8bc02aa74`、`98156a213`，成员限额挪到「团队管理 → 成员」）。feat 上 vitest 1809/1809、vue-tsc、lint、go build 都过。**还没做**：feat 集成测试、walkenv 走查（重建后一起做）。S3 首版 `00c195906`/`43f496114`/`74c78b9cb` 两份评审都是「修完再合并」（安全 M1 变体冲突、M2 fail-open；正确性 #1 指纹含 users.updated_at 导致每 2 秒全量重载等），合并清单 A–O 已退回 impl-s3，要求先变基到 `98156a213`。待负责人决定：①本机 `sub2api` 库被 impl-s3 误连并升级了 173 条上游迁移和 11 条 gatex 迁移（见记忆 local-sub2api-db-trap）；②团队管理员是否保留成员限额总览；③I1：模型改成全员时授权行保留还是清空。
- **S3**：`impl-s3`（executor）在新工作区 `scratchpad/s3/wt`（本会话 scratchpad `56d65e9c…`），分支 `wip/catalog-s3b`（从 `2425afa26` 开），任务：变基到 `c538bcaf5`、补完、全量验证、真实网关证明；测试库 `gatex_test_cat6`、证明库 `gatex_s3_proof3`（已建）。交付后 lead 复跑 → 独立评审（code-reviewer + security-reviewer）→ 修复退回 impl-s3 → cherry-pick → walkenv 走查。旧的 `wip/catalog-s3` 分支保留不动。

## ★ 17:55（用户关机前）

- **feat HEAD `c538bcaf5`**：S2 评审修复（`58261ac81`、`b35951dcc`）、S4 评审修复（`d521b6e2e`..`b5dabc941`）、测试数据修复（`c538bcaf5`）都已合入。feat 上串行集成 7 包全过，vitest 1808/1808，build / vue-tsc / tripwire 过。
- **全新项目（greenfield）**：没有外部账号，所有账号都从「模型供应商」建；目录来源只能是供应商账号；发布只改分组成员；已发布编码不能在供应商编辑里删改（409）。
- **walkenv 走查（c538bcaf5，做了一半）**：私有化部署 Qwen3（账号 7）建好、测试连接通过、WS 关；接入供应商 DeepSeek（账号 8）建好、生成两份目录草稿、测试连接通过；`deepseek-chat` 定价后发布成功，账号 8 只多了公共分组 9，映射不变。**没做完**：①用公共分组 Key 真实调用 `deepseek-chat` 拿 200、下架后 404；②旧草稿 `gpt-4o-mini`（来源是种子旧账号 1，不是供应商）发布被拒，但提示是「需要启用的来源和完整的价格」——要查接口返回的是不是 `GATEX_MODEL_ACCOUNT_NOT_PROVIDER`，如果前端把它显示成了价格提示就是文案 bug；列表里它还显示「1/1 可用」，对非供应商来源应显示不可用。
- **walkenv 在 /private/tmp 下，重启会清空**：脚本已备份到 `/Users/qqz/work/ai-workspace/DIG/GateX-walkenv-backup/`（不含 src-*，用 `build.sh <commit>` 重建）。恢复：把备份拷回新的 scratchpad，或直接在备份目录里跑（脚本里的路径若写死旧 scratchpad 要改）。数据库在 docker 容器 `gatex-walk-pg` / `gatex-walk-redis` 里（已停，未删），`up.sh` 会复用。
- **S3（按成员授权 + 网关钩子）**：impl-cat 在做，分支 `wip/catalog-s3`。关机前 lead 已把它的全部改动打成 WIP 提交 **`2425afa26`**（45 个文件，基于 `b35951dcc`，未验证、未变基到 c538bcaf5）。工作区在 /private/tmp，重启后用 `git worktree prune` 清掉旧记录、新建工作区继续。S3 任务包要点：表 `gatex_model_grants`（迁移 0012）、`middleware/gatex_model_grants.go` 包住 `GroupModelAllowlist`（`routes/gateway.go:61` 一行 GATEX-HOOK）、WS 每轮检查 `openai_gateway_handler.go` ~3107 一行 GATEX-HOOK、快照 + Redis 广播 + 30s 兜底、团队管理员转授规则、「团队 → 模型授权」页、真实网关证明（A 200 / B 404 / 撤销后 30s 内 404）。
- impl-prov 已无任务。截图 `providers-fix-claim.webp`、`providers-fix-external-proxy.webp` 已过时。

新会话先读这份，再读 `docs/gatex/six-items-plan.md`（六项改动的负责人决定和进度表）、`docs/gatex/models-catalog-design.md`（模型目录、公共分组、供应商接入设计，§5a S0 结论、§6 负责人决定）、`docs/gatex/roadmap.md`、`docs/gatex/followups.md`（已知限制、上游改动清单、部署清单）、`docs/gatex/providers-routing-notes.md`。

## 0. 重启后第一件事

1. `ListAgents`，看 `b-catalog`、`b-rate`、`fe-usage` 还在不在。它们的报告发给 lead，恢复的会话会收到。
2. 机器只有 16GB 内存：**同一时间只跑一套集成测试**（先 `pgrep -fl "go test -tags integration"`），一律带 `-p 1`；vitest 用 `--maxWorkers=2`。新会话全局有 `GOFLAGS=-p=2`、`VITEST_MAX_FORKS=2`。
3. 等 S2、S4 的报告，按第 3 节流程复验合并。

## 0a. 13:13 更新：团队已按用户要求全部停下

- **S2 已 cherry-pick 到 feat**（`2107ef36f` 后端、`83b30effc` 前端；原提交 `8589d0b6d`、`f93f04b3d`），go build、vue-tsc、tripwire 通过；**还没做**：feat 上的集成测试、独立评审（`s2-review` 刚启动就按用户要求停了，需重开）、walkenv 走查。b-catalog 自测：集成全过；真实网关证明发布后 200、下架后 404，用量行计费正确（`scratchpad/catalog-s2/proof/`）。
- b-catalog 报告里要裁决的点：空映射账号只允许同名编码（别名 400）；非空映射账号新增的编码在该账号的其他分组也可用（上游映射按账号，不加钩子避免不了）；access=granted 的模型在 S3 之前不进白名单（失败关闭）；下架后 WS 开关不恢复；凭据读改写与管理员并发编辑会竞争（漂移检测能发现）；公共分组被管理员删掉后不重建；空白名单用哨兵 `gatex:none`；简易模式发布返回 503。
- S2 还没有一次完整的单次串行（`-p 1`）集成全绿记录：之前的绿是分两次、没加 `-p 1` 跑的；13:13 的串行重跑被停掉了。在 feat 上补跑一次即可。
- S4（b-rate）：集成测试（PID 84874）在停之前自己跑完了，全过；但 **S4 没有提交**，`wip/providers-s4`（`scratchpad/rate/wt`）里前后端都是未提交改动，后端文件已 stage。重启后让 b-rate 按任务包提交（前后端分开，提交说明已写好：`scratchpad/rate/msg-s4-backend.txt`、`msg-s4-frontend.txt`），再复验合并。它自测：后端 build/gofmt/vet/单测 -race/tripwire 过，零上游改动；前端 vitest 1761/1761、构建过；截图 `providers-s4-*.webp`。与任务包不同的取舍待裁决：私有化部署先保存再测试（上游测试只能测已保存账号）；每模型类型和上下文窗口存成供应商行上的一个 JSON 列表；旧的上游账号表单抽屉删掉了（外部账号只能改调度，本页不再改分组绑定）；「清除错误」换成「恢复调度」（清错 + 开调度）；删除账号后供应商行残留（无害）。
- 停下时所有代理都 idle，机器上没有 `go test` 在跑。

## 1. 仓库与分支

- 仓库 `/Users/qqz/work/ai-workspace/DIG/GateX`；`upstream` = `Wei-Shaw/sub2api`（推送已禁用），基线 v0.2.24（`5c2982a81`）。
- 分支 `feat/gatex-team-foundation`，HEAD `6bf3f8d57`（本文提交之前），**从未推送**。每块验收后本地提交，不推送。
- 上游 `frontend/` 零改动；上游后端只允许带 `GATEX-HOOK` 标记的最小改动，每个钩子文件在 `backend/internal/service/gatex_tripwire_test.go` 登记。
- 迁移编号：gatex_0006 限流、0007 高级调度默认开、0008 未用、0009 模型目录、**0010 给 S2（公共网关）、0011 给 S4（供应商）**。

## 2. 六项改动进度（详表见 six-items-plan.md「进度」）

已合并并验证（walkenv 走查过）：
- 藏控制台 + 系统设置（`/platform/settings`，三个开关）；高级调度默认开（迁移 0007）。
- 限流策略：策略 + 绑定（成员 / Key），Redis 固定窗口，人和 Key 同时生效；walkenv 实测成员 3 次/分钟第 4 次 429，未绑定成员不受影响。walkenv 里留着策略 `walk-rpm3` 绑在 alice 上。
- 调用明细：全平台记录接口（游标分页、93 天上限）、AIStack 式筛选栏、列设置、错误请求页签；默认列在 1440/1764 宽不横向滚动。
- 模型目录 S1：目录表、草稿/版本、`/platform/models` 管理页（还不能发布）。
- 界面细节：下拉框选项读屏可读、弹层在弹窗内挂载（GxSelect / GxDropdown / GxDateRangePicker 共用 `components/base/internal/modalPortal.ts`）、空列表只留页头新建按钮、默认策略说明改提示。

进行中（子代理，未提交或未合并）：

| 代理 | 切片 | 工作区 | 分支 | 测试库 |
|---|---|---|---|---|
| b-catalog | S2 发布对账、公共网关、漂移检测、真实网关证明 | `scratchpad/catalog-s2/wt` | `wip/catalog-s2`（自 `09d35a186`） | `gatex_test_catalog3` |
| b-rate | S4 供应商两种接入（私有化部署 / 接供应商）、`gatex_providers` | `scratchpad/rate/wt` | `wip/providers-s4`（自 `09d35a186`） | `gatex_test_providers1` |
| fe-usage | 待命 | `scratchpad/usage/wt` | — | — |

13:05 因内存吃紧，我停掉了 b-catalog 的集成测试（PID 87106 及子进程），让它等 b-rate 的跑完（PID 84874）再用 `-p 1` 重跑。任务包原文在本会话记录里；要点见 six-items-plan.md 和设计文档 §2–§3。

待派：
- S3 成员级授权 + 网关钩子（`routes/gateway.go:61` 包一层 `GatexModelGrants`，WS 每轮钩子在 `openai_gateway_handler.go:3103`），依赖 S2 的 `gatex_public_gateway`，S2 合并后派。
- S5 成员侧目录读目录、新 Key 默认公共分组（依赖 S2、S3）。S6 / M4 存量 Key 改绑已搁置（负责人决定 8）。

## 3. 工作方式（用户定的，必须遵守）

- 编排模式：实现和评审交给不同子代理；我复跑测试、看报告、cherry-pick 到 feat、walkenv 走查、用中文汇报。
- 每块：实现 → 我复跑（vue-tsc、全量 vitest、go build、tripwire、集成） → 改动大时独立评审 → 修复退回原实现代理 → 复验 → walkenv 走查 → 本地提交。
- 工具规则（每个任务包都要重申）：改文件只用 Edit/Write；Bash 只跑单一用途的短命令，不写 heredoc、内联脚本、长串联；脚本先写成文件；临时目录不删除，用新子目录；容器和进程按确切名字或 PID 停；编辑工作区前 `git status --short --branch`。
- 每个回复以「呱!」开头，中文；UI 不加多余的二级说明文字。AIStack 只读。不要问参考环境密码。

## 4. 验证命令

- 前端（`gatex-web/`）：`pnpm exec vue-tsc --noEmit`、`pnpm lint:check`、`pnpm test`、`pnpm build`。
- 后端：`go -C backend build ./...`；`gofmt -l`；`go -C backend vet -tags integration,unit ./internal/gatex/... ./internal/handler/... ./internal/service/...`；`go -C backend test -tags unit -race -count=1 ./internal/gatex/...`；tripwire `go -C backend test -tags unit -count=1 -run GatexTripwire ./internal/service/`；集成 `env GATEX_TEST_DATABASE_URL='postgres://qqz@/gatex_test?host=/tmp&sslmode=disable' go -C backend test -tags integration -count=1 -p 1 -timeout 40m ./internal/gatex/...`（URL 要加引号；`gatex_test` 是我的，代理用各自的库）。
- 已知非回归：上游 `internal/service` 带 `-race` 有上游测试自身的数据竞争（不带 `-race` 全过）；`handler/admin` 的 `TestGrokImportProbeFailureLogDoesNotIncludeErrorMessage` 并发跑偶发失败；`internal/repository` 的 `TestAliyunCaptchaVerifier_TransportError`。
- 最近一次复验（`26fae1899`）：vitest 1825/1825；集成测试在 `df5946afe` 全过；service 包不带 `-race` 全过。

## 5. 后台进程、端口、目录

- walkenv（构建 `09d35a186`，未包含之后的纯前端修复）：`/private/tmp/claude-501/-Users-qqz-work-ai-workspace-DIG-GateX/c2648d02-9001-44b1-a96f-fca94250a014/scratchpad/walkenv`。
  - sub2api PID 44582 监听 127.0.0.1:28090；假上游 node PID 44581 监听 28091；容器 `gatex-walk-pg`（28432）、`gatex-walk-redis`（28379）。
  - `down.sh` 停止；`build.sh <commit> > build-<commit>.log`；`env GATEX_LOGIN_CAPTCHA=math ./up.sh` 启动；登录 admin@walk.test / WalkAdmin123。限流探测脚本 `probe/rate-burst.mjs <人> <次数>`。
  - S0 对象：分组 s0-composite id 8；账号 4、5、6（不可调度）；团队 s0；成员 s0-a / s0-b；Key s0-key-a。
- 其他监听端口不属于 GateX：18090、18191（AIStack 会话的 sub2api）、13000（AIStack 前端）、7265（Chrome MCP）。
- 子代理的 S2 真实网关证明可能会起自己的服务，端口看它们的报告。
- 截图目录 `gatex-web/dist/progress-shots/`（gitignore）。
- 旧工作区很多（`git worktree list`），只有第 2 节表里的三处在用。

## 6. 需要用户知道或决定的事

- TPM 是否计入缓存读 Token（目前计入，与 AIStack 一致）。
- 运维页 TPS(千) 轴在低流量时显示 0.0；仪表盘迷你图 1280 高度上限；南向成本列口径（actual_cost vs account_cost）、南向输出速率 vs 1000/TPOT。
- 全局默认限流策略对平台管理员自己也生效（管理员有成员行），办法是给管理员绑一条无规则策略（`followups.md`）。
- 部署事项见 `followups.md`：验证码默认 math 需前后端一起发；`gatex.console` 默认关；迁移 0007 会把 `openai_advanced_scheduler_enabled` 改成 true。
- 测试数据库：本机 PG17 `/tmp:5432`，用户 `qqz`。

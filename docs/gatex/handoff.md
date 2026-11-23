# GateX 交接（2026-11-23）

新会话先读这份，再读 `docs/gatex/v1-plan.md`（初版范围、菜单、实现顺序、已定决定）和 `docs/gatex/followups.md`（已知限制、对上游的改动清单、部署清单、各轮补充）。

## 1. 仓库与分支

- 仓库 `/Users/qqz/work/ai-workspace/DIG/GateX`，私有仓库 `zxcrf/GateX`；`upstream` = `Wei-Shaw/sub2api`（推送地址已禁用），基线 v0.2.24（`5c2982a81`）。
- 分支 `feat/gatex-team-foundation`，HEAD `e9ef4a0e4`，本地约 30 个提交，**从未推送**。用户要求：每个切片验收后本地提交，不推送。
- 上游合并演练：上游没有比 v0.2.24 新的版本号；拿 `upstream/main`（只多一个改版本号文件的提交）演练过，无冲突。演练留下的工作区 `…/scratchpad/merge-rehearsal/upstream-main-328db26f4` 和本地分支 `rehearsal/merge-upstream-main-328db26f4`，不要推送。
- 已知瑕疵：提交 `02d9911a9` 意外带上了前端代理暂存的 `Segmented.vue` 改名，所以 `02d9911a9`、`f3d41db71` 两个提交单独检出时前端编译不过；之后的提交已恢复一致。推送前如需每个提交都能单独构建，可整理这两个提交。

## 2. 工作方式（用户定的，必须遵守）

- 编排模式：我负责编排、调度和最终裁决；实现和评审交给不同的子代理。每个切片：实现代理 → 我复跑测试 → 独立评审代理 → 修复退回原实现代理 → 我再复验 → 本地提交。
- 提交前先看 `git diff --cached --stat`（代理会 `git mv`/`git rm`，暂存区里可能已有别人的改动），用显式路径 `git add`。
- 工具规则（写在仓库 `CLAUDE.md`，每个任务包都要重申）：改文件只用 Edit/Write；Bash 只跑单一用途的短命令，不写 heredoc、内联脚本、长串联；需要脚本先写成文件再按路径执行；临时目录不删除，用新子目录；容器和进程按确切名字或 PID 逐个停。违反这些会弹权限确认框打断用户。
- 每个回复以「呱!」开头，中文。
- 对上游文件的改动必须最小，带 `GATEX-HOOK` 标记；上游 `frontend/` 零改动。

## 3. 已完成（全部已本地提交）

后端（`backend/internal/gatex/`）：GateX 用户/团队/成员三张表与团队树；安装引导与回填；登录、选团队、上游令牌守卫；单写同步与待同步队列；团队与平台管理接口；团队用量（总数、记录列表、趋势、按模型）；请求体采集 → 异步写 Elasticsearch → 按用量记录读取（带权限和审计，真实 ES 8.15.5 验过）；登录验证码开关（默认关）；成员余额、搜索、角色保护；人员管理（成员关系、按人强制下线、新建、删除）；团队密钥列表与启停 + 管理员锁（上游两处挂钩 + `api_keys` 上的触发器）；成员限额（并发、RPM、按平台配额）+ 版本号防覆盖；移除成员自动回收余额、冻结金额、删除前余额检查、平台结清、清除认领与崩溃恢复；余额总览、全局流水、余留列表；上游用户反查真实身份；`display_status`。

前端（`gatex-web/`）：外壳与菜单（按 `v1-plan.md` §2）、登录与强制改密、个人资料、工作台、API 密钥（我的）、团队管理（结构、成员、额度调拨）、团队仪表盘、全平台仪表盘、调用明细（我的/团队/全平台 + 请求/响应正文 + 导出）、模型目录、运维监控、公告（铃铛与管理）、审计日志、用户管理、系统状态、合规确认页。

## 4. 进行中（未提交）

**前端 F-wave-4 及其修复轮**（代理 `fe2`）：团队密钥页（`/keys/team`）、限流策略页（`/team/limits`，含版本号冲突处理）、全平台视图显示真实身份、移除成员/删除团队/删除用户的余额界面、新建/删除用户、结清。修复轮代理报告完成（5 次全量测试通过），但交接时我复验发现：

- `pnpm build` 失败：`src/views/team/__tests__/LimitsView.spec.ts` 第 50/322/353/461 行用了未定义的 `mockLimitsVersion`（代理可能还在改）。
- 第二次全量测试时 `AnnouncementBell.spec.ts` 有两个用例失败（时序问题，类似之前修过的偶发失败）。

已让 `fe2` 修这两处后停下并报告。**新会话：读它的报告 → 复跑 `pnpm exec vue-tsc --noEmit`、`pnpm lint:check`、`pnpm test`（至少 3 次）、`pnpm build` → 全绿后提交 `gatex-web/`。** 这一批已经过一轮独立评审；修复轮之后未再评审、未做浏览器走查（这一轮不允许起服务）。

## 5. 剩余工作（按顺序）

1. 提交上面的前端修复轮。
2. **账单 & 充值**页面（前端）：平台和团队管理员的余额总览（`GET /gatex/team/teams/:id/balances`）、全局流水（`GET /gatex/admin/transfers`）、余留列表（`GET /gatex/admin/leftovers`，可结清）；成员的"我的账单"（余额、`GET /gatex/team/me/transfers`、消费、订阅）。成员没有充值入口；兑换码、支付订单走控制台。后端接口已齐。
3. **模型供应商**页面（前端，上游接口不变）：列表、筛选、启停调度、测试、清错误；API Key 类型账号的新建和编辑（编辑必须保留表单没展示的凭据字段）。OAuth 接入、批量导入、代理走控制台。
4. **路由策略**页面（前端，上游接口不变）：分组路由（模型路由规则、回退分组）、账号调度（优先级、并发、负载系数），全局参数只读。调度模板等 MVP 后调度移植。
5. 每块照常：实现 → 复验 → 独立评审 → 修复 → 真实服务走查（需要先打开 Docker；本机交接时 Docker 未运行）→ 提交。
6. MVP 之后：调度移植（Default、权重、TTFT）、现场数据迁移（`v1-plan.md` §4）。

## 6. 子代理

- `fe2`：前端实现者，守工具规则，继续用它（用 SendMessage 续派）。
- `b10-backend`：后端实现者，当前空闲；后端初版接口已齐，有缺口再派。
- 评审每次新开（code-reviewer / security-reviewer），只读，结果通过 SendMessage 回报。
- 代理撞用量上限时，等恢复后用 SendMessage 让它从停下处继续，不要新开代理重做。

## 7. 需要用户知道或决定的事

- 部署清单（详见 `followups.md`）：`jwt.access_token_expire_minutes` ≤ 15；`server.trusted_proxies`；单节点 ES 设 `gatex.request_log.es.number_of_replicas: 0` 并配 30 天保留策略；`allow_user_view_error_requests` 决定成员能否看错误请求；模型目录需要开 `model_plaza_enabled` 并至少配一个渠道。
- GateX 登录没有二次验证（上游的 TOTP/通行密钥挂在原生用户行上，无法复用）。
- 管理员锁只锁单把密钥，成员仍可新建；要彻底挡住得停用成员。
- 结清负余额会凭空补钱（仅平台管理员）。
- 被停用团队的历史用量和正文，上级团队管理员和平台管理员仍可查看。
- 测试数据库：本机 PG17 `/tmp:5432`，用户 `qqz`，`GATEX_TEST_DATABASE_URL='postgres://qqz@/gatex_test?host=/tmp&sslmode=disable'`；本机没有 `golangci-lint`，最近的提交都没跑 lint。

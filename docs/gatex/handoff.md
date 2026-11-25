# GateX 交接（2026-11-25）

新会话先读这份，再读 `docs/gatex/roadmap.md`（各切片状态、MVP 之后的事项）、`docs/gatex/v1-plan.md`（初版范围、菜单、已定决定）、`docs/gatex/followups.md`（已知限制、对上游的改动清单、部署清单）、`docs/gatex/providers-routing-notes.md`（账号、分组接口的实测语义）。

## 1. 仓库与分支

- 仓库 `/Users/qqz/work/ai-workspace/DIG/GateX`，私有仓库 `zxcrf/GateX`；`upstream` = `Wei-Shaw/sub2api`（推送地址已禁用），基线 v0.2.24（`5c2982a81`）。
- 分支 `feat/gatex-team-foundation`，HEAD 见 `git log`（本文最后更新时为封堵上游登录 `14b68b477` 之后的文档提交），**从未推送**。用户要求：每个切片验收后本地提交，不推送。
- 本批（`e9ef4a0e4..14b68b477`）上游 `frontend/` 零改动；后端只动 `backend/internal/gatex/`。
- 已知瑕疵：提交 `02d9911a9`、`f3d41db71` 单独检出时前端编译不过（意外带上了 `Segmented.vue` 改名）。推送前如需每个提交都能单独构建，可整理这两个提交。
- 合入方式：实现代理在 `wip/*` 分支（各自工作区）提交，变基到 feat 最新提交，我复验后 `git merge --ff-only` 或 cherry-pick。可先用 `git merge-tree --write-tree --name-only A B` 演练冲突。

## 2. 工作方式（用户定的，必须遵守）

- 编排模式：我负责编排和最终裁决；实现和评审交给不同的子代理。每块：实现 → 我复跑测试 → 独立评审 → 修复退回原实现代理 → 我复验 → 真实服务走查 → 本地提交。
- 提交前看 `git diff --cached --stat`，用显式路径 `git add`。
- 工具规则（仓库 `CLAUDE.md`，每个任务包都要重申）：改文件只用 Edit/Write；Bash 只跑单一用途的短命令，不写 heredoc、内联脚本、长串联；需要脚本先写成文件再按路径执行；临时目录不删除，用新子目录；容器和进程按确切名字或 PID 逐个停。
- 每个回复以「呱!」开头，中文。UI 不加多余的说明文字。
- 对上游文件的改动必须最小，带 `GATEX-HOOK` 标记；上游 `frontend/` 零改动。
- 参考环境 `http://10.1.251.235:8000`：用户自己登录，不要问密码。

## 3. 验证命令

- 前端（在 `gatex-web/`）：`pnpm exec vue-tsc --noEmit`、`pnpm lint:check`、`pnpm test`（多跑几次查偶发）、`pnpm build`（产物进 `backend/internal/web/gatexdist`，已 gitignore）。
- 后端（在 `gatex-web/` 下用 `go -C ../backend`）：`build ./...`；`gofmt -l internal/gatex`；`vet -tags integration,unit ./internal/gatex/...`；`test -tags unit -race -count=1 ./internal/gatex/...`；集成测试 `env GATEX_TEST_DATABASE_URL='postgres://qqz@/gatex_test?host=/tmp&sslmode=disable' go -C ../backend test -tags integration -count=1 -p 1 -timeout 40m ./internal/gatex/...`（必须加 `-timeout 40m`，默认 10 分钟会让 teamsvc 超时）。
- 若 shell 里有 `VITEST_MAX_THREADS=2`/`VITEST_MAX_FORKS=2`，单文件跑 vitest 要加 `--maxWorkers=2 --minWorkers=1`。
- 最近一次复验（`1430953a9`）：vue-tsc、lint 干净；全量 1592 例两轮全过；构建通过。后端集成测试在 `547434c76` 全过。

## 4. 本批已完成（2026-11-23 至 11-25）

- 账单 & 充值（F9）、订阅分配（并入账单 & 充值的“订阅”页签，含按团队分配）。
- 仪表盘按 AIStack v1.1-tcl 还原（区间卡、Token 分项趋势、模型表与下钻、Top 用户下钻、成员工作台、分钟级时间）；后端补 TTFT/TPOT/输出速率分位等。
- 运维监控按上游还原（只读）。
- 外壳：顶栏与 logo 区等高、团队切换在右上角、侧栏可收起；工作台并入仪表盘做页签。
- 登录页按 AIStack 重做；后端内置算数图形验证码（`gatex.login_captcha`：off | challenge | math，空值 = math；`gatex.login_captcha_expire` 必须带单位，30s–10m）。验证码获取限流 30/分钟、300/小时（按可信 IP），前端 429 有倒计时。
- 模型供应商（F6）：API Key 账号的列表、筛选、启停调度、测试（SSE）、清错误、新建、编辑、删除。编辑时凭据按“详情非敏感键展开 + 改动键”提交，extra 保留所有非服务端管理的键并在提交前重读详情。
- 路由策略（F7）：分组模型路由规则（清空发 `{}`）、回退分组、账号调度（优先级、并发、负载系数逐格编辑），OpenAI 调度器全局参数只读；账号行链接到 `/platform/providers?search=<账号名>`。
- 负责人决定（2026-11-25，记在 `v1-plan.md` §5）：封住上游登录；验证码强度够用；只用邮箱登录，不做协议勾选、忘记密码、深色模式；供应商表单白名单/映射页签显示条目数（`be53e1eae`）。
- 封堵上游登录（`f1331b5cb`、`14b68b477`）：GateX 令牌守卫带 `BlockPlatformAdmin`，所有验证码模式都启用。平台管理员行和没有成员记录的 role=admin 行走上游任何登录式发令牌路径，都得到与密码错误相同的 401（不做专门错误码，否则成了密码探测口）。没改上游文件。安全评审过，walkenv 实测：上游登录对正确和错误密码回复一致，GateX 登录、控制台照常。上线前后各一步，见 `followups.md` 的“上线步骤”。

## 5. 剩余工作

1. **仪表盘微调**：南向分布、五块运维面板、活跃卡昨日/本月、按天错误统计已做（2026-11-25，后端 `6db86cb36`、`0d9c74db8`，前端 `a1d22409f`、`dd4324480`、`73305a9c4`、`a4601e53b`、`cbdcc389e`）。31 天上限的夏令时余量 `f0ad679d2`。其余微调等用户意见。模拟数据预览：在 `scratchpad/preview/` 下建新工作区后 `VITE_GATEX_MOCK=1 vite --port 5199`，登录 admin@gatex.dev / gatex123，验证码 7。
2. 第 8 节里的部署事项。
3. MVP 之后的事项见 `roadmap.md` §2（调度移植暂不做，已记录）。

## 6. 走查环境 walkenv

- 目录 `/private/tmp/claude-501/-Users-qqz-work-ai-workspace-DIG-GateX/c2648d02-9001-44b1-a96f-fca94250a014/scratchpad/walkenv`（会话临时目录，可能被清掉）。`build.sh <commit>` 建工作区并编译；`env GATEX_LOGIN_CAPTCHA=math ./up.sh` 以算数验证码模式启动（`run-backend.sh` 默认 off）；`down.sh` 停止。
- 地址 http://127.0.0.1:28090，管理员 admin@walk.test / WalkAdmin123；PG 容器 `gatex-walk-pg`（127.0.0.1:28432）、Redis 容器 `gatex-walk-redis`（28379）；假上游 127.0.0.1:28091。
- walkenv 没有 `openai-default` 分组，所以新建账号不会自动绑默认分组；真实环境会绑（见 `providers-routing-notes.md`）。

## 7. 子代理（本会话 `gatex-c2` 的队友，全部 idle）

- 实现者：`fe-billing`（账单、订阅、登录页）、`fe-prov`（模型供应商）、`fe-route`（路由策略）、`fe-dash`（仪表盘，待命等微调）、`b-dash`（仪表盘后端、登录验证码后端）。
- 评审（只读，用过即弃）：`f9-review`、`subs-review`、`route-review`、`bdash-review`、`dash1-review`、`dash2-review`、`ops1-review`、`ops2-review`、`names-secreview`；调查：`dash-survey`、`ops-survey`。
- 新会话很可能联系不到这些代理：先 `ListAgents`，找不到就按任务包格式新开（目标、范围、背景文件、验证命令、用 SendMessage 回报、第 2 节工具规则）。

## 8. 需要用户知道或决定的事

- 部署：升级后登录验证码默认从 off 变成 math，前后端必须一起发；`server.trusted_proxies` 配错会让全平台共用 30 次/分钟的验证码额度；`gatex.login_captcha_expire` 不带单位（如 `120`）会启动失败。其余见 `followups.md`。
- 上游登录已封。上线前调对账接口清查没有成员记录的管理员行（升级后它们没有任何入口），上线后对平台管理员强制下线一次；管理员 API Key 是 GateX 之外的长期管理员凭据（`followups.md`）。
- 其余既有事项：GateX 登录没有二次验证；管理员锁只锁单把密钥；结清负余额会补钱（仅平台管理员）；被停用团队的历史数据上级仍可查看。
- 测试数据库：本机 PG17 `/tmp:5432`，用户 `qqz`；本机没有 `golangci-lint`。

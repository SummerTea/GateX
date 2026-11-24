# 模型供应商与路由策略：上游接口语义（2026-11-23 调查 + walkenv 实测）

为 F6（模型供应商）、F7（路由策略）原生页面准备。路径相对 `backend/internal`、`frontend/src`。

## 账号更新（PUT /admin/accounts/:id）是部分更新 + 部分合并

- 标量字段（name、priority、concurrency、load_factor、status、proxy_id、expires_at…）不传不改。`load_factor ≤ 0` 清除；`proxy_id = 0` 清除代理。
- `group_ids` 非 nil 就整体重绑，**传空数组解绑全部分组**。
- `credentials` 传了非空对象：请求里没有的**非敏感键会被删除**（base_url、model_mapping、pool_mode、custom_error_codes、header_overrides、国产供应商的 api_protocol…），敏感键（api_key 等，清单见 `service/account_credentials_redact.go:4-15`）没给就保留。实测：只发 `{base_url}` 会丢掉 model_mapping 和 custom_error_codes。
- `extra` 传了就整体替换，只保留少数受管键。实测：发 `{}` 丢掉 openai_responses_mode。
- **安全做法**：只提交改动的顶层字段；改凭据时提交"详情里的非敏感 credentials 展开 + 改动键"，api_key 留空表示保留（须详情 `credentials_status.has_api_key` 为真）；不改 extra 就不发 extra。实测这样编辑 api_key、model_mapping、extra 都不变。
- 列表和详情都已脱敏，不回显 api_key。
- 加入分组可能返回 409 `mixed_channel_warning`，用户确认后带 `confirm_mixed_channel_risk=true` 重试。
- 新建时 group_ids 不传**或传空数组**，都会自动绑启用中的 `<platform>-default` 分组（`service/admin_account.go:499-512`，按名字匹配；handler 不设 `SkipDefaultGroupBind`），没有这个分组才不绑。新账号会立刻承接被授权该分组的团队流量，混合渠道检查也对它做。

## 测试账号（POST /admin/accounts/:id/test）

- SSE（test_start、status、content、test_complete{success}、error）。**失败也是 HTTP 200**，要解析事件。
- 真实打一次上游（可能产生上游费用）；**不写 usage_logs、不计费、不写 ops 错误日志**（实测）。
- 成功后自动恢复账号的 error/限流等运行态，**但不恢复 `schedulable`**（walkenv 实测）：测试失败（如上游 401）会把账号置为 `status=error` 且 `schedulable=false`；清除错误或再测试成功只把 status 拉回 active，可调度开关仍是关，要手动打开。
- `GET /:id/models` 返回的不一定是 model_mapping 的键（实测 openai 账号只返回 gpt-4o）。
- 上游前端 `api/admin/accounts.ts` 的 testAccount 封装是旧版（按 JSON），不要照抄。

## 启停与清错误

- `status`（active/inactive/error，PUT）与 `schedulable`（POST /:id/schedulable）是两个开关，控制台列表的开关是后者。
- `POST /:id/clear-error` 清 error、限流、模型限流、临时不可调度；`/:id/recover-state` 更温和。

## 分组路由

- `model_routing` 是"模型模式 → 账号 id 列表"，只对 anthropic、openai 平台生效。
- **清空规则必须发 `{}`**；发 `null` 不清空（实测，控制台删光规则发 null 是上游的 bug）。只关闭用 `model_routing_enabled=false`，规则保留。
- 回退分组 `fallback_group_id`（≤0 清除）、`fallback_group_id_on_invalid_request`（仅 anthropic/antigravity，目标须 anthropic 且非订阅分组）；不能自引用、成环，目标不能开 claude_code_only。
- 账号调度（priority、concurrency、load_factor）在账号对象上，各自单字段 PUT；load_factor 上限 10000。
- "全局参数"：`GET /admin/settings` 的 `openai_advanced_scheduler_*`，只读展示；`PUT /admin/settings` 是整体写入，不用。`gateway.*` 配置不经 API。

## 分组与团队授权的交互（实测）

- **删除分组**：上游立即删掉成员的 allowed_groups，团队管理页和成员可见分组立即正常；`gatex_team_groups` 留下悬空行，对账不清，下次保存该团队授权时被删。无功能影响。
- **改分组平台**：不拒绝、不报错、不提示混合渠道；已绑定账号与平台不再匹配，该分组下所有 key 立即 503 `No available accounts`，且**不进 ops 错误日志**。GateX 不开放改平台。

## 建议继续走控制台

OAuth 接入与重新授权、批量导入导出、CRS 同步、代理、TLS 指纹、国产供应商额度探测配置、复合路由、调度模板、`gateway.*`、`PUT /admin/settings`、openai 影子账号、上游计费探测。

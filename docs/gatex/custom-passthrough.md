# 私有协议小模型透传（/x/{模型编码}）

客户「小模型汇总」表（飞书表格 小模型汇总，2026-12-05 读取，16 个模型）全部经此入口接入。

## 语义

- 入口：`ANY /x/{模型编码}` 或 `ANY /x/{模型编码}/{上游路径}`，必须带平台 API Key（`Authorization: Bearer` 或 `x-api-key`）。
- 鉴权照常：密钥状态、过期、额度、IP 规则、分组、成员模型授权（编码取自 URL）。**不看余额**：调用不计费。
- 转发：方法、请求体（逐字节）、query、请求头原样发往账号的 `Base URL + 上游路径`。去掉的只有平台凭据（`Authorization`、`x-api-key` 等）、`Host`、`Content-Length`、`Accept-Encoding` 和逐跳头。账号填了 API Key 时以 `Authorization: Bearer <账号 Key>` 发往上游。客户端自带的 `Cookie` 等头原样带上。
- 回写：上游的状态码、`Content-Type`、响应体原样返回，错误状态也一样。只有连不上上游（传输失败）才换账号重试。
- 记录：每次转发都写一条用量记录，费用恒为 0，任何价格都不生效。入站端点记为 `/x/{模型编码}`，上游端点记为实际上游路径。请求日志（ES）只记元数据，不存请求体和响应体。
- 不做：计费、内容安全审计、协议转换、流式/WebSocket 透传（响应整体读完再回写）、异步回调回流。
- 只勾「透传」能力的账号不会被 `/v1/chat/completions`、`/v1/embeddings` 等标准入口选中。

## 管理员接入一个模型

1. 模型供应商 → 新增 → 私有化部署。协议选「私有协议透传」，Base URL 填下表的服务地址，模型编码和上游模型都填下表的编码。只有上游需要 Key 时才填 API Key。这类账号不做连接测试，因为测试会发聊天请求，私有协议上游答不了。
2. 模型目录 → 该编码 → 来源选刚建的账号，计费方式选「按次」，单价 0（填别的价也不会扣费），发布。
3. 可用范围 `all` 对所有成员开放；`granted` 时按成员授权。

Base URL 填完整服务地址时，调用方用 `/x/{编码}`。只填 `http://主机:端口` 时，调用方要在后面接原路径（`/x/{编码}/{原路径}`）。下表全部按完整服务地址配置。

| 模型编码 | 类型 | Base URL（服务地址） | 上游 Key |
|---|---|---|---|
| funasr-audio | audio | http://10.30.159.7:9081/v1/asr | — |
| asr-async-process | audio | http://10.30.159.12:33720/tuling/asr/v21/ist/async/process | — |
| asr-process | audio | http://10.30.159.12:33720/tuling/asrc/v3/process | — |
| whisper-asr | audio | http://10.30.159.35:8001/gc_tele/asr | — |
| pic-imageocr | image | http://10.30.159.35:8008/gc_telegpt/imageOCR | — |
| sn-mac | image | http://10.30.159.35:5004/gc_telegpt/sn_mac | — |
| pic-fiberdetaildet | image | http://10.30.159.35:8004/gc_telecv/fiberDetailDet | — |
| pic-portstatusdetect | image | http://10.30.159.35:8007/gc_telecv/port_status_detect | — |
| pic-opticalboxdet | image | http://10.30.159.35:8003/gc_telecv/opticalBoxDet | — |
| pic-fttrimgquality | image | http://10.30.159.35:8006/gc_telecv/fttrImgQuality | — |
| pic-fiberfulldet | image | http://10.30.159.35:8005/gc_telecv/fiberFullDet | — |
| pic-fiberboxdet | image | http://10.30.159.35:8002/gc_telecv/fiberBoxDet | — |
| pangu-s-text-embedding | embedding | http://10.30.159.36:7802/apiaccess/textembedding/embeddings | — |
| pg-image-feature | embedding | http://10.30.159.36:7802/image_feature | — |
| qwen3-embedding-0.6b | embedding | http://10.30.159.7:8910/qwen3/v1/embeddings | `apikey` |
| qwen3-reranker-0.6b | rerank | http://10.30.159.7:8911/qwen3/v1/rerank | `apikey` |

向量和重排也走透传：请求体里的 `model`（如 `qwen3-embedding-0.6B`、`pangu-s-text-embedding-v1`）原样发给上游，不需要和编码一致。

## 调用方迁移

请求体不变。只改地址和鉴权：

```
旧：POST http://10.25.104.245:31284/gc_tele/asr
    Host: whisper.route.cn
    Authorization: Bearer sk-m-20260430whisperasr...
新：POST http://<GateX 地址>/x/whisper-asr
    Authorization: Bearer <GateX 平台 API Key>
```

旧的 `Host` 头不用再带，带了也不影响。

## 表里需要和客户确认的

- **sn-mac**：原始样例的请求体字段是 `imageBase64`，网关样例是 `image`。透传不改字段，调用方必须按上游实际接受的字段发。
- **asr-async-process**：上游按请求里的 `callback` 地址直接回调调用方，回调不经过网关，也不会被记录。
- **讯飞两个模型**（asr-process、asr-async-process）：样例带 `Cookie: JSESSIONID=…`。透传会原样带上调用方的 Cookie。如果这个会话 Cookie 应该由平台统一持有，需要另加账号级 Cookie 注入（目前请求头覆写禁止设置 Cookie）。
- **pic-imageocr**：两条样例都指向旧网关地址，没有给出直连地址；服务地址一栏是 `10.30.159.35:8008`，按它配置。表里没有类型，按图像识别（image）处理。
- **qwen3 两个模型**：样例的 `Authorization: Bearer apikey` 是上游自己的 Key，配在账号上；调用方改带平台 Key。

## 部署注意

- 上游全是内网 `http://`。默认配置 `security.url_allowlist.enabled=false`、`allow_insecure_http=true` 可以直接用。若开启 URL 白名单，要把这些主机加入 `upstream_hosts` 并打开 `allow_private_hosts`。
- 请求体上限沿用 `gateway.max_body_size`（base64 图片和音频走这个上限）。

## 实现与上游改动

GateX 自有文件：`service/gatex_custom_passthrough.go`（能力、URL 拼接、转发）、`handler/gatex_custom_passthrough.go`（选号、失败切换、零费用记录）、`server/routes/gatex_custom_passthrough.go`（路由链与合成路由解析）、`server/middleware/gatex_custom_passthrough.go`、`gatex/providers`（协议 `passthrough`，写 `openai_capabilities: ["passthrough"]`，Key 可选）、`gatex/reqlog/redact.go`（`/x/*` 只记元数据）、控制台私有化部署抽屉。

对上游的改动（都带 `GATEX-HOOK`，已登记在 `gatex_tripwire_test.go`）：

- `service/account.go`：`SupportsOpenAIEndpointCapability` 对 `passthrough` 调 `IsCustomPassthroughAccount`。
- `service/openai_gateway_usage.go`：`OpenAIRecordUsageInput.RecordOnly`；为真时费用置 0。
- `handler/endpoint.go`：`/x/` 开头的路径先于子串匹配，记成 `/x/{编码}`。
- `server/routes/gateway.go`：调用 `registerGatexCustomPassthrough`。这条链不挂 `rejectConflictingFields`：它会剥 BOM、拒重复键，破坏原样转发，而这里本来就不从请求体读模型。`gateway_request_field_conflict_test.go` 的计数相应减一。
- `server/middleware/api_key_auth.go`：透传路由跳过余额检查。

## 验证（2026-12-05）

- 单测：URL 拼接与路径校验、能力隔离、请求原样转发与头清洗、上游错误原样返回、传输失败切换、RecordOnly 对有价模型仍为 0、`/x/` 入站端点、路由链（授权按 URL 编码、重复键请求体不被拒）、余额豁免、providers 协议读写。
- 真实实例端到端（全新库，假上游回显）：控制台接口建两个透传供应商（无 Key 的完整地址、有 Key 的主机地址），发布（其一按次单价 0.5），公共分组建 Key 调用。验证了：路径、query、请求体逐字节、平台 Key 不外泄、账号 Key 换上、Cookie 透传、上游 422 原样返回、未发布 404、无 Key 401、聊天入口选不到透传账号、3 条记录费用为 0、余额不变。
- 没验证：真实客户上游；ES 请求日志在真实 ES 上只记元数据（有单测，没有端到端）。

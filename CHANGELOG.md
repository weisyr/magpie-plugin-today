## 1.0

- 纯原话模式正式版：只发用户原话+附件，指纹绑定复用 Today 会话，辅助请求本地拦截，产物下载逐跳跟重定向，文件/SVG 经 DSH write+present 交付，天气卡，声明上下文 50M，显示名称 Today。

## 0.5.8

- 修每轮新开任务：DSH 声明工具时 sessionKey 被设成账号级常量，指纹查找被跳过、绑定对不上。去掉该捷径，纯原话一律走指纹绑定。

## 0.5.7

- 声明上下文改 50M：DSH 按历史文本估上下文，图片 base64 内嵌会被算成几十万 token 提前压缩；上下文实际在 Today 侧处理。usage 本就报文字估算。

## 0.5.6

- 拦截后台辅助请求（Timeline 报告、JSON 修复、CONTEXT CHECKPOINT、自动压缩摘要）：本地回一句不上游，不再在 Today 端新开任务；指纹计算剔除这类消息。

## 0.5.5

- 显示名称改为 Today（国际站 Today Global）；声明上下文改 1M（与 Muse 插件一致，纯原话模式下仅影响 DSH 压缩时机）。

## 0.5.4

- 真机：交付的 SVG 点开空白——DSH write 写文本原文，插件却给了 base64。修：SVG/文本/JSON 类解码成原文再 write。另：上游同名预览图与交付文件重复显示，同名预览图不再内嵌。

## 0.5.3

- SVG 产物内嵌在 DSH 能显示但点不开，改走 write+present 工具交付（落 today-deliver/ 后呈现），普通图片仍内嵌。

## 0.5.2

- 真机：图片能取回了，但每轮在 Today 端新开任务、记忆不对。根因：流式回合没收到 DONE（空闲超时收尾）时指纹别名没登记，下一轮认不出对话。修：只要收到过回复文本，收尾一律登记绑定别名。

## 0.5.1

- 真机反馈产物下载全失败（artifacts 404 / api 307 / download 403 / share 409）且诊断串刷屏：下载改手动逐跳跟重定向并记录 Location 目标，失败说明只回状态码序列。形象 zip 的 markdown 是尖括号 data URL，交付提取此前没认，write+present 没触发，一并修。

## 0.5.0

- 按 Muse 插件 1.0 逻辑补齐交付层：DSH 标题请求本地拦截（不发上游）；对话指纹绑定（此前原话+上轮回复多把别名钥匙，同一 DSH 对话复用同一 Today 会话、不同对话不串记忆）；重试去重（同一请求紧接着重试回放结果，不重复生成）；文件/视频产物与形象资源 zip 经 DSH 自己的 write+present 工具交付到 today-deliver/ 并呈现，不再把大 data URL 塞正文（图片仍内嵌）；天气回复附 dsh-ui 天气卡。绑定映射仍在插件内存，重启后断一次（凭据形状是 cookie 串，无法像 Muse 插件那样存进凭据包）。

## 0.4.12

- 「导出形象资源」不再给链接（真机直链/share-links 均 404）：插件带鉴权下载全部资源，纯 JS store zip 打包 `today-avatars.zip` 直接回传（markdown data URL 链接 + OpenAI file content 双给），视频逐个 `![状态](data:video/…)` 内嵌；产物回传视频/文件同理下载内嵌，链接仅作下载失败兜底。

## 0.4.8

- 纯对话原话透传：剥掉 DSH 拼进 user 消息的 `<system-reminder>` / `<available_skills>` 技能目录等注入块（含未闭合块）；最后一条只剩注入时往前找真正用户原话，附件保留。

## 0.4.7

- 修复「导出形象资源」拉错字段：真机验证 `/v1/config` 的 `defaultAvatars` 是默认剪影头像，顶部 6 个动物形象在同响应的 `defaultAvatarStatesGroups`/`defaultAvatarGroups`/`characters`。改为优先逐个提取顶部形象字段，`defaultAvatars` 仅兜底并在清单标注来源；无资源时回显配置顶层字段便于定位。

## 0.4.6

- 新增「导出形象资源」特殊指令：在 DSH 里发送 `导出形象资源`，插件用已登录 token 拉 `GET /v1/config` 的 `defaultAvatars`（6 个默认形象各状态动画 URL），逐个带鉴权下载转 data URL 回传并列清单；不发给 Today 智能体、不耗对话额度。国内站/国际站同构适配。下载失败/超限保留原链接并标注。

## 0.4.5

- 插件显示名改为 Today~DSH（provider id `today`/`today-global` 不变，覆盖导入保留登录）；图标换为 duruoxian/today-magpie-bridge 的图标。
- 非图片产物复查：文档/表格/演示/视频/音频/压缩包/PDF/CSV/JSON/HTML 均带登录态下载转 data URL 内嵌；JSON/HTML 产物不再被误判错误页丢弃；octet-stream 按文件头嗅探类型并补扩展名；取 Content-Disposition 文件名；失败保留原链接回退。
- 说明文档写清 agent-to-agent 定位：调用 Today 智能体、无法调用 DSH 内置工具、纯对话原话透传。

## 0.4.4

- 产物带登录态下载转 data URL 内嵌（图片 8MB / 文件 16MB 上限），ver_ 内部 id 不再当文件名，下载失败保留原链接并明说。
- 纯对话模式默认开启：只发最后一条用户原文（保留附件图片），不传 system/工具/历史；`pureChat: false` 恢复旧行为。

# Changelog

All notable changes to `magpie-plugin-today` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [0.4.3] - 2026-12-21

- 产物地址为相对路径、协议相对地址或只给 `path`/`storagePath` 时，按站点 API 基址补全，不再静默丢弃。

## [0.4.2] - 2026-12-21

### Fixed
- **Generated file artifacts are returned to the client**: images, documents, spreadsheets, presentations, video, audio, archives and other attachments found in Today assistant message parts are appended as Markdown (images embedded, other files as download links) in streaming, non-streaming and polling responses, deduplicated across snapshots.

## [0.4.0] - 2026-12-07

### Added
- **Dual-site native tool calling (Device Tools / Function Calling)** for both China (`today`) and International (`today-global`):
  - Registers or idempotently reuses a deterministic `linux-connector` device per `(site, account)` (no extra disk state, resilient to 115s JWT rotation).
  - Uploads OpenAI `tools[]` to `PUT /registry/devices/{id}/tools` after WebSocket handshake.
  - Handles `invocation.request` → `invocation.ack` + `client.received` → suspends the WebSocket run and returns standard OpenAI `tool_calls` (streaming, non-streaming, and chained multi-step tool loops).
  - Resumes the exact same WebSocket run via `invocation.result` when the agent returns `role: "tool"`, with pop-on-resume and timeout cleanup to prevent leaks.
  - Declares `capabilities.toolcall: true` by default (configurable via plugin option `tools: false`).
- **Redesigned bilingual documentation**: split into `README.md` (English) and `README.zh-CN.md` (简体中文) with centered hero logo, badges, Mermaid architecture diagram, and compact feature/privacy tables.
- Added `CHANGELOG.md`.

### Fixed
- Used explicit `iterator.next()` instead of `for await ... break` when suspending a tool call so reasoning/thinking frames emitted before `invocation.request` never prematurely close the WebSocket.

## [0.3.0] - 2026-12-07

### Added
- **`reasoning_content` passthrough**: streams and aggregates Today AI thinking parts as standard OpenAI `reasoning_content` (enabled by default; disable with `reasoning: false`).
- **First-turn `system` / `developer` prompt preservation**: preserves system instructions on the first turn of each isolated task conversation without repeating them on subsequent turns.
- **Upstream `429 Retry-After` forwarding**: passes upstream rate-limit `Retry-After` headers through to Magpie / agents.
- **Concurrent `/api/token` deduplication**: `TokenKeeper` shares in-flight token exchange promises per `(site, account)`.
- **Optional `TODAY_BROWSER_PROFILE` env var**: lets users opt in to a dedicated isolated browser profile directory while keeping the default ephemeral `mkdtempSync` temp directory deleted immediately on close.

## [0.2.3] - 2026-12-07

### Security
- **SSRF prevention for image attachments**: restricted `attachmentsOf()` and `buildAttachmentParts()` to accept `data:image/*;base64,...` data URLs only, removing all remote/localhost `http(s)` image fetching.

### Changed
- Added explicit `"Unofficial, at your own risk"` disclaimer to registry metadata and README; merged into `magpie-community/plugins` (PR #2101).

## [0.2.2] - 2026-12-06

### Fixed
- **Eliminated concurrent multi-model switching race**: extended per-account `modeLocks` across both model-switch `PUT` and `POST /v1/messages` via `serializeSend`.
- **No silent model fallback on 403**: returns a clear 403 error without falsely marking the session expired when the account tier lacks access to the requested model.
- **Polling resilience**: fast-fails on `401`/`403` during HTTP polling fallback and detects assistant `state: "failed"` / `"error"`.
- **Request compatibility**: honors `init.signal` and `init.headers` when `fetch` is called with a string URL; sets `signIn: "expired"` on `auth.refresh` auth failures.

## [0.2.1] - 2026-12-06

### Added
- **Model Services v2 catalog & selection**: supports `GET /v1/model-services/catalog`, `GET/PUT /v1/model-services/selection`, and `GET /v1/model-services/custom-models/configs` with seamless fallback to `/v1/pricing/status` (fixes International `today-global` showing only 1 model).

## [0.2.0] - 2026-12-06

### Added
- **One-click isolated browser sign-in (CDP)** for both `today` and `today-global`: launches a temporary Chrome/Edge/Chromium/Brave window on `127.0.0.1` CDP, reads `HttpOnly` session cookies with strict site-domain allowlist, and deletes the temporary profile immediately on close.

## [0.1.0] - 2026-12-06

### Added
- Initial dual-site Today AI provider plugin (`today` for `todayai.cn`, `today-global` for `today.ai`) for Magpie and OpenCode 1.x / 2.x.
- Phone SMS OTP (CN), Email OTP (Global), Cookie/Bearer paste, WebSocket streaming + HTTP polling fallback, per-session task isolation, image uploads, and usage quota reporting.

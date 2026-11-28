# 2026-11-28 · 团队工作区 Playwright 消费回执

责任仓 `agilelynx-playwright`。实施基线 `feat/m2-package` / `5237d4b85e4bd2727e29138f935899bcb6555b01`。[包侧设计](../specs/2026-11-28-team-workspaces-design.md) · [P1/P2/J1 计划](../plans/2026-11-28-team-workspaces.md)。

## 来源与接收门槛

协调设计已进行一轮独立审查，原稿有 1 BLOCKER、7 HIGH、2 MEDIUM。TW-1 为审后派工版本，协议生产方冻结及真实浏览器证据按实施任务收口。

| 来源 | 本轮接收状态 |
| --- | --- |
| `agilelynx-app` · `docs/cross-repo/local-api-shape.md` | 接单时的 API2 文档修订 `2026-11-19-p2.1`，路径 v1 / API2，SHA-256 `cffb94d12cce56efd8b3be173cb1926006bca35eb50fcc3873089e682f2ee564`。后继候选见下文消费审阅。 |
| `agilelynx-app` · `docs/cross-repo/env-spec.schema.json` | Env Spec v1，SHA-256 `32f48c9af3d8fd7f4b4c643ded573683c6162c74abae093019a981e8771dbc34`。向量来源见 [SOURCE.md](../../test/vectors/SOURCE.md)。 |

A0 交齐完整路由、读写 DTO、错误/生命周期语义、schema、向量和冻结摘要后开始 API3 消费。A2 提供能力与真实接口，A5 提供实际启动 usage 和附件关联，app 牵头 J1。

接收时专项核对三处包侧调用链。个人 v1 和团队 v2 如何分别进入显式作用域并拒绝跨主体重放，启动结果不确定或多人认领时如何查询与收尾，reporter 与 worker 如何通过同一作用域及实际启动关联交接 run、usage 和附件。团队同步可用性的证明由 app/server 提供。

## 首批本地验证

P1a 已完成。回环 HTTP 测试支持在实际请求到达后控制回复，可重现 Bearer 刷新和迟到响应。两个 worker 回归验证个人列表拒绝与迟到 start 拒绝均保留原错误，未扩大 fallback 或误发 stop。reporter 子进程回归验证已发出的信号遭遇迟到拒绝时保留原退出码。三项使用合成业务拒绝，证据覆盖 API2 客户端行为。

| 检查 | 结果 |
| --- | --- |
| `npm run build` | PASS |
| `npm test` | 15 文件，232/232 PASS，含公开入口类型检查和部分 Chromium 测试 |
| `npm run test:e2e` | 49/49 PASS，含真实 Playwright 子进程、测试 Chromium/CDP 和假本地 API |
| `npm run lint:words`、文档链接与 `git diff --check` | PASS |

环境为 macOS 27.2.1（26B131）arm64、Node 22.16.0、npm 10.9.2、Playwright 1.64.1。首批交付为文档和测试的本地提交。

## API3.3 消费审阅

已复核 app 提交 `3412baf702a0f9df350dbfbc4597a3451ec5942a` 的 `docs/cross-repo/2026-11-28-team-workspaces-implementation.md` 所列本地候选。下列 SHA-256 从该提交的 Git blob 重算，与 app 回执一致。冻结结果由 app 回执维护。

| app 来源（`docs/cross-repo/`） | 版本 | SHA-256 |
| --- | --- | --- |
| `local-api-shape.md` | `2026-11-28-api3.3` | `863ad84fc326a356041bc7c1dd4df6ab9102a6d0e143ea507ea62e843a819ed6` |
| `local-api-v3.schema.json` | 同上 | `4e154f9e3d980bc309100c153721431b79b65ee3904c5f589de922cfc421a73a` |
| `local-api-v3.examples.json` | 同上 | `d6cad7d789eb07a36fd2c54f98f1f0a580fab53358287d7f312f37d42ab9ed87` |
| `env-spec-v2.schema.json` | 2 | `2b3e7a9bb9d08d24bcd9dc3929e00153aa37749bb14d4a72ae1f437bb6060681` |
| `env-spec-v2.examples.json` | 2 | `9796320cf4c84bbe1a9dd4ab1503f974f91b8fb30488a275df90a87ea4cb06d3` |

一致项涵盖 API2 旧路由与个人 v1、API3 的显式个人及团队作用域、401 重新核对同一上下文、v2 UUID 按 `parallelIndex` 取用、团队禁止 fallback、attempt/claim 收尾以及实际 start usage 和分离的附件声明/登记。v2 相对引用同目录 v1 schema，app 和包的 v1 schema 字节一致。P2 用 start 返回的实际 `profileUsageId`，登记附件时保留 app 审批，区分登记响应的字节 SHA 和读取响应的清单 SHA。云端 `TW-1.server.3` 由 app 消费；包的依据为本地协议。

| 请 app 冻结前确认 | 具体差异及消费影响 |
| --- | --- |
| API3 基线读取的响应形状 | 个人和团队 GET baseline 均声明 `200 Baseline`，schema 的 `Baseline` 是裸 `{cookies,origins}`，同时被 PUT 使用。API2 读返回 `{storageState,savedAt}`，当前包按该外层取得恢复状态。请明确 API3 两个 GET 是否有意改为裸响应并省去时间戳，或为 GET 单列响应 DTO，并给两类读向量。 |
| GET claim 传输位置 | 个人与团队实例状态 GET、基线 GET 的请求列使用 `Claim` 或 `OptionalClaim`，与 POST stop 共用命名。请明确 GET 使用的传输位置、实例和 claim 的确切键名，以及个人基线可省略和成对字段规则，以便客户端编码和 app 路由守卫一致。 |
| Revision 上限的验证归属 | 正文限制非负 i64 十进制字符串，`$defs.Revision` 仅拒前导零等格式错误，结构校验接受 `9223372036854775808`。请明确上限由结构或语义校验承担，并给 i64 最大值和越界向量。包保留十进制字符串。 |

确认 47 条候选路由唯一且 DTO 引用齐全，API2 原章节正文相同。以 Draft 2020-12 独立校验了 28 个 API3 和 8 个 Env Spec v2 结构正反例。API3 基线响应和 revision 另用上述边界值验证。两份 app 向量已逐字节复制到本仓测试目录，新增两项回环 HTTP 回归，覆盖旧 stop 在 Bearer 刷新后服从原主体锁定，以及有效 v2 输入在 API2 上被拒且始终未查询档案或启动 fallback。候选 schema 保留在 app。

本批 `npm run build`、`npm test`（15 文件 / 234 项，含新增回归）、措辞、文档链接和差异检查均通过。集成沿用首批测试记录。

P1b/P2 运行时接线等待 app 澄清和冻结。A3.0 单独约束完整同步，app 牵头 J1。推送、部署与真实 app 联合验收均未执行。

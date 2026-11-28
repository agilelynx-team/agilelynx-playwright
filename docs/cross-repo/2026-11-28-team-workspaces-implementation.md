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

三处审阅差异由 app API3.5 关闭，见下文。

## API3.5 冻结消费

来源为 `agilelynx-app` 的 `277b4e0` 及该提交的 `docs/cross-repo/2026-11-28-team-workspaces-implementation.md`。冻结修订 `2026-11-28-api3.5` 恢复基线读取外层，固定 GET claim 成对 query、无请求体，并约束 revision 的非负 i64 范围。Env Spec v2 schema 与向量沿用 API3.3 表中摘要。

| app 来源（`docs/cross-repo/`） | SHA-256 |
| --- | --- |
| `local-api-shape.md` | `925e597fb95947972e050b4e048b528dfb233d52b5135b9c2249d425c1f15bb4` |
| `local-api-v3.schema.json` | `ca67d1197e29d92d2c21d676667273937897199cf3ea859ac3b2efbfbf4237d6` |
| `local-api-v3.examples.json` | `87538460cb5bd8cfc43da785ab34f3aa0b625813d85619996697cbc6069f98ed` |

P1b 接线覆盖 API2 个人兼容、API3 v1 显式个人与 v2 团队范围、主体变化时拒绝重放、UUID 与 `parallelIndex`、attempt 恢复与 claim 停止、基线和只读诊断。团队全程禁用 fallback。P2 按项目组登记、使用实际启动 usage、批量上报并登记应用批准的附件。Playwright 的 reporter 启动回调与 worker 创建可能重叠，包用权限受限的临时文件原子交接运行关联，worker 最多等 5 秒，文件只携带本地上下文、运行引用和配置摘要。已登记运行的 reporter 只上报匹配该运行与主体的 scoped worker 信号。收尾超时后停止派发该批剩余请求。

本批 `npm run build`、`npm test` 254/254、`npm run test:e2e` 50/50、措辞、差异、两版 schema 导出和零运行时依赖检查通过。重新确认冻结 SHA、四份分发/向量副本字节一致和 47 个 API3、8 个 Env Spec v2 结构向量。双 worker 集成使用测试 Chromium 和假本地 API，控制 worker 在 run 登记响应之前启动，再验证每个 worker 的启动引用和实际 usage、按信号登记附件以及登记拒绝不改变退出码。真 app 证据见下节，包侧尚未执行 J1。

### 现场验收清单

| 验收 | owner 现场输入或操作 | 自动执行责任及当前入口 |
| --- | --- | --- |
| 真 app / 两 worker / N 与 N−1 | 提供或安排可交互的 macOS、Windows 测试设备及测试账号时段。现场有系统授权提示时由设备持有人确认。 | **app / 内核责任方** 准备测试构建、有效测试票、同品牌 N 和 N−1 的 major/build 或正式标识，建立隔离数据和每个大版本两份合法 Profile。**包** 核对握手、固定 Env Spec，按 N、N−1 分开跑两次 `workers=2`，自动比对两槽选档与实际构建。个人 API2 示例已有程序入口，真实窗口及第二内核证据仍待 app 确认。团队完整入口仍缺。 |
| 基线 | 若真实测试站点需要交互登录，由获授权人员准备测试账号登录态并在应用或终端确认，现场响应系统钥匙串提示。 | **包** 执行保存和恢复测试、验证会话与测试写入隔离，只记录数量。**app** 准备合法 Profile 和基线、核对本机存储及清理。个人 CLI 已有入口；团队需 A2 的 claim 和基线路由可用，涉及完整同步的验收还依赖 A3。 |
| GUI 报告与附件 | 现场打开应用「测试报告」核对两次运行在正确工作区或组下显示，必要时在 GUI 对测试附件路径做显式授权。 | **包** 生成测试和报告，自动核对运行 ID、两个 worker 的真实 usage、附件关联和退出码。**app** 核对 GUI 渲染、审批持久化、同步和下载。调试候选可验局部报告和 signals；端到端团队真实启动 usage、附件与 GUI 仍待 A2/A5。 |

常规构建、单测和假 API/CDP 集成由包执行。app `42e222e` 在隔离 macOS 调试桌面已验证进程启动与 fixture 可用性，当前可手测工作区、分组、邀请、成员与 Profile 摘要；这轮由 app 提供合成账号与验证码，无需 owner 自备 Windows 或解锁钥匙串。步骤见 app 同名回执的「人工验收准备」。本轮包侧对选定本机发现位置的只读探测未取得可用握手。app 调试候选握手仍为 API2，尚未公告 `team-workspaces-v1`。J1 按可用入口逐项由 app 牵头，A3.0 仍约束完整状态同步。历史 Task 10 继续用原验收表。

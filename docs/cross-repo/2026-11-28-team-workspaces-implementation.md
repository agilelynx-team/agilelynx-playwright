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

## TW1-CLOSE-20261129

消费冻结来源仍为 app `277b4e0` 的 API3.5 Git blob，摘要及分发副本复核与上表一致。固定宿主和现役范围见 app `199228d9bc8208ad6705ac0d911024c3192d0529` 的同名回执与 `docs/cross-repo/2026-11-29-team-workspaces-e2e.md`。包本轮基线 `d72557fff4a89e6a350aa466cc583967ebe5460e`，运行时代码和包文件无改动。

| 证据 | 自动验证结果 |
| --- | --- |
| 本机发现和品牌内核 | 默认发现文件存在，握手无响应。登记库只读查到 M152 dev build 0 / `152.0.7977.140`，两份旧档案和可执行文件存在。实际内核探针退出 0，`brand=agilelynx`、`issuer-tier=dev`、票代次 0，major/build 一致。使用新隔离档案，默认库只读。 |
| 真 app 服务与内核 | macOS 27.2.1 arm64，Node 22.16.0 / Playwright 1.64.1。既有 headless 在独立库创建档案返回平台安全存储 `User interaction is not allowed`。复用 app 已构建的 `agilelynx_lib`（SHA-256 `2a32d823c4f582abf6389462d57b50ec9762d780833fa0f7fb15a98b916e2b3c`）、`build_services`、`api::serve`、测试 `MemoryStore` 及 app 现有 debug 本地票源。真实 REST 返回 API2，实际启动上述品牌内核。macOS 钥匙串、桌面 GUI 和正式票源另验。 |
| 真 app 个人两 worker | 原源码和独立 tarball 消费证据保留握手、CDP、两槽用例数、基线键恢复、报告存在和退出码。补强驱动在同一独立 tarball 上复验两份专用档案的 CLI 基线，两轮各两 worker、每槽各两项。每项写入并读回额外 Cookie 和 localStorage，后一项核实前项键已清除，同时核对基线恢复。通过、通过、故意失败的 Playwright 退出码依次为 0、0、1，直接计时 reporter 收尾约 2.80、2.96、3.04 ms。 |
| 物理内核和同轮相交 | seed、两轮通过和故意失败共四个阶段均采到两个不同的 CDP browser PID，同属自有隔离宿主并在同一次系统子进程采样中存活。两个实际可执行路径均匹配品牌探针，文件 SHA-256 为 `20382e34dd1c3dd40235e803c0543c61360172b68d5eb117836e11e3424ed7d8`。 |
| 报告逐项核对 | worker 记录与 Playwright JSON 对齐后，对 SQLite 逐项核对三条 run 的结果/计数、12 条 signals 的测试 ID/槽位/档案/状态与 12 个独立合成附件。故意失败轮另核对截图及错误上下文两个文件。定向测试覆盖同槽位全通过复用附件、重复、漏报、跨轮、错状态、错关联和报告内自洽但与 worker 实际 start usage 不同等反例。团队 usage 比对驱动只完成定向测试，真 app 团队链仍待生产方。 |
| 故障 | 第二次通过轮对两个真实浏览器 context 执行 CDP 离线和恢复，合成站点请求按预期失败并恢复。受控关停独立 app 监听后，原客户端读取返回 `app_not_running`。监听已退出。这些证据不关闭 Task 10 的 issuer 断网与 TTL，也不关闭团队租约、撤权和切号相交。 |
| 打包与常规检查 | `npm pack --json` 36 文件 / 52,140 压缩字节，`agilelynx-playwright-0.1.0.tgz` SHA-256 `965fc3754f10b0a6a3730006f501afd8da24c81a39084c0891fd7f1a03cd35aa`。独立项目离线安装、主入口/reporter/两版 schema 导出及上表真 app 运行通过。构建、254 项单测、50 项假本地 API/CDP 集成、措辞和差异检查通过。 |
| Windows | 包与 app 都有 `windows-latest` 自动矩阵，包远端最近绿单对应 `5237d4b8`，两仓自托管 runner 列表为空。本批 macOS 没有 Windows 执行入口或 Windows 品牌产物。 |

审查后首次复验链接的本机 debug 库 SHA-256 为 `103972e4d89a9902ca36633a60836e783193a197212fe3323ecb04485cd4d6f1`。当时观察到 app checkout HEAD 为 `7247748`，该库未绑定确切源码提交，原来源记录保留。

### 固定源码复验

从 app `199228d9bc8208ad6705ac0d911024c3192d0529` 的 Git 归档用独立 target 执行 `cargo build --locked --offline --features test-util --bin agilelynx-headless`。宿主二进制 SHA-256 为 `a6433578e6f122f1566e8837aaefc24d433bc48de14841dc2bbfb69296f46a18`。server fixture 从 `8a773d8110656106209e0eabafbabda53efd783e` 的 Git 归档启动，云规范、schema、向量与 TW-1.server.3 冻结摘要一致。两仓构建输入和运行数据均隔离。app `local-api-shape.md` 的该提交快照补充预览路由和 outbox 描述，API3.5 冻结 schema、向量与原接收记录一致。

- **个人 API2**。独立 tarball 与 `2e267e7` 驱动完成两份档案的 CLI 基线保存、两轮两 worker 和故意失败轮。四个阶段各采到两个品牌 M152 浏览器子进程同时运行，实际路径与探针一致。基线外 Cookie 和 localStorage 逐项验证，报告核对 12 条 signals 和 14 个文件（含失败轮两份附加文件），退出码为 `0 / 0 / 1`，reporter 最长约 3.24 ms。使用真实 REST/CDP、隔离 `MemoryStore` 和 dev 本地签票。
- **个人 scoped 局部预览**。握手保持 API2 且无团队 capability，常规包客户端仍选 API2。另通过 tarball 的 scoped 客户端和直连 HTTP 测试真实 CDP、claim 分离与释放、attempt 重放/冲突/取消、基线读写与错误 query/无效 claim、停止 operation 和旧实例拒绝。固定 app 生产方的 E09 另以实际回环账号登录和切号复验旧 context 拒绝。完整 API3 个人握手与团队实际启停、usage、附件仍待交付。
- 宿主进程退出 0，app 和 server 监听关闭，隔离运行目录移除。正式票、系统钥匙串、原生 GUI、N−1 和 Windows 继续待验。

### 固定团队局部预览

app `f5278b7c98139c52f3d55aaf7480167b6eacbf1a` 和 server `be6058ed200b85ec910df7d820bf5c8ba16241da` 各自以 Git 归档隔离构建。app 使用 `test-util,dev-seed` 的 `serve-fixture`，二进制 SHA-256 `ac14b0ee62838791bb053c33fbb1465a85be03cb96637d9050407d56981e0435`。server 使用 `tw1-http-v1` 回环 fixture，实测 TW-1.server.4 组资格 GET 200。真实握手为 API2，无团队 capability，现役包正常协商拒绝 Env Spec v2。下列 scoped 结果来自单独直连测试。

- **空档案与报告**。按 `parallelIndex` 选择实际发现的两份档案。错开两个 start 请求，两轮均采到绑定 app 隔离宿主且同时存活的两个品牌 M152 子进程，真实可执行路径与探针匹配。Playwright 通过轮退出 0，故意失败轮退出 1。每轮从真实 start 取 2 条 usage，按 run、项目、槽位、档案、实例和 revision 对照 app SQLite、云报告及 4 条 signals。故意错槽 start、伪造 usage 和错槽 usage 均拒绝。两轮共 9 项附件声明逐项对齐 ID、关联与本机独立文件字节，未批准登记和 pending 下载按预期拒绝。另在固定生产方 E14 验证经 fixture 批准的附件分片、恢复及下载。
- **生命周期与状态门禁**。两轮核对不同 claim 共用实例、释放首个 claim 后浏览器继续存活、后继实例拒绝旧 claim 和非当前 context。最后 stop 确认 CDP 端口拒连并返回 `team_state_unsupported`，空档案原 head 未移动。另用固定 server 在独立组分别提交真实 current 和 baseline，app 两次启动均返回 422，同名失败 attempt 无结果，两个已存在 revision 保留。固定生产方 E09、E15–E17 另验证过实际切号旧 writer、崩溃恢复、claim 和租约撤销。
- **原并发启动 FAIL**。固定 app `f5278b7c` 时，两个合法槽位同时向同一 run 首次 start，最小直连复现返回 200 和 403 `local_scope_changed`，即时查询 context ID 相同，只有成功槽持久化 usage，失败槽无 CDP 地址。另一轮曾在同 attempt 重放遇到同码，另有完整通过轮。错开 start 只用于隔离完成浏览器与报告复验。修复候选结果见下节。完整团队 J1、团队基线导入、状态同步和新密钥迁移继续开放。共享生命周期改动另跑生产方真实 M152 个人 scoped 定向测试，1 项通过。

### 固定私有附件消费复验

app 固定源码 `498d6d890455737c4ebc9c6a171d6b7f314a57f2`，server `be6058ed200b85ec910df7d820bf5c8ba16241da`。两端使用独立 Git 归档、依赖及构建目录。包使用原独立 tarball，实际执行其 reporter 上报、审批匹配、登记和收尾。正常协商保留真实 API2，仍拒绝团队 v2。局部验证驱动在测试进程内将原 writer 经真实 scoped REST 取得的 run 和唯一审批根交给 reporter，包运行代码及握手未改。

macOS arm64、品牌 M152 build 0，单 worker 经 CDP 实测，实际 app 子进程路径与探针一致。报告验证 1 条真实 usage、1 条 signal、2 项独立附件声明。批准的文件由 app 经真实回环 Worker 写入隔离私有 R2，共两片、4,194,561 字节。app SQLite 确认为 `sent`，app REST 下载与原始字节、文件及分片清单 SHA-256 一致。Worker 请求计数为 1 次上传初始化、2 次分片写入、1 次完成和 2 次经 app 的分片读取。错 run 审批与正确 run 的根外路径均返回 403，未批准附件保持 pending、未传输且下载返回 409。Playwright 退出 0，审查后复验的 reporter 收尾约 186 ms。app、浏览器 CDP 和 server 监听已关闭，隔离运行数据已清理。

复验使用两个独立分片内容。将首片前缀误作尾片的红测曾通过旧数据的逐字节比较，修正后同一变异被拒绝。完整验收由 [隔离编排器](../../test/real-app/team-attachments/run-fixture.mjs) 启动固定 app 和已安装离线依赖的 server fixture。编排器使用 `--fixture-attachments 1` 和一份空团队档案 `TW1 worker A`，分别写 `consumer.log` 和 `cloud.log`。云侧计数必须实测为 1 次上传、2 次分片写入、1 次完成和 2 次分片读取。增加一次未挂接的上传或缺少计数都会使完整验收失败。

将 `test/real-app/team-attachments` 和父目录的 `evidence.mjs` 放入独立 tarball 消费者的同一相对位置。使用固定 app 回执中的构建命令，进程见证工具编译沿用下节。从独立消费者执行以下命令，日志目录使用新位置。

```sh
node test/real-app/team-attachments/run-fixture.mjs \
  --app-bin "$AGILELYNX_J1_APP_BIN" --server-dir "$AGILELYNX_J1_SERVER_DIR" \
  --kernel "$AGILELYNX_J1_KERNEL" --witness "$AGILELYNX_J1_WITNESS" \
  --log-dir "$AGILELYNX_J1_LOG_DIR"
```

独立复核关闭 `307afad` 的两项 Important，无新增 Critical 或 Important。复核方独立运行 3 项定向断言通过，协调核对 manifest 全部输入与证据摘要。真实两片正例和分离的云计数获接受。额外上传负控仅在编排器本地将计数从 1 调整为 2，消费者退出 0、完整验收退出 1，实际未创建额外 R2 对象。早期 403 和负控前置失败保留为失败记录。

本轮维持 API2 握手且无团队 capability。本附件阶段保留当时的并发 start FAIL，后继复验见下节。完整团队 J1、Windows、N−1、原生 GUI 与生产方 blob 身份对账、expiry CAS/二次 GC、GUI 下载缺口继续开放。

### 并发 start 与同 attempt 重放复验

固定 app `1f78fdfac781f0f2ee6cfc01a33b4829083e49cf`，运行时修复来源为 `bcbb444` 与 `a6043d6b282bd75b9714e557f5e55eac2b1eee12`。server 保持 `be6058ed200b85ec910df7d820bf5c8ba16241da`。两端用 Git 归档隔离构建，app debug 宿主 SHA-256 `9ff7c84f20c035b56e02ba8a89b661b95850bec015a446c86767f586477cd767`。独立 tarball、macOS arm64 和品牌 M152 build 0 沿用；真实握手保持 API2 且无团队 capability。

同一 raw scoped 局部环境连续运行两轮通过和一轮故意失败。每轮以两个已连接的回环 TCP 连接成对发送 start，物理 CDP 就绪后成对重放同一 run 的原 attempt。六组均为 200/200，发送窗口在任一响应头到达前有交集。start 重叠约 721–914 ms，replay 约 58–75 ms。整个复验的 context、`generation` 和 `auth_generation` 一致。每轮见证器确认两个品牌浏览器同时存活，逐级匹配宿主、固定 app 二进制启动的独立 session supervisor、对应浏览器 PID 和内核路径。重放保持原 instance、claim、usage 和 CDP；每轮只有两条实际 usage，失败错槽 start 没有 usage。三轮 Playwright 退出 `0 / 0 / 1`，核对 12 条 signals 和 13 项附件声明。

正常释放 claim、最终退出和旧 claim 隔离通过，空档案停止仍返回 `team_state_unsupported`。同候选的固定生产方 E17 验证撤权关闭目标 CDP，另一实例继续运行并续约。单 worker 附件另用 `--supervised` 复验，真实 R2 计数为 `1/2/1/2`，两个审批负例仍为 403，未出现意外的 `local_scope_changed`。本轮没有强杀浏览器 supervisor，监听和合成运行数据已清理。原 app `f5278b7c` 并发 FAIL 保留为历史。

包侧 `97614ab` 独立复核关闭，无新增 Critical 或 Important。复核确认固定见证器源码及六份实际驱动副本，协调核对两份 Git 归档来源和全部输入与证据摘要。三轮真正并发的 start/replay、双品牌浏览器与 usage/report、E17 撤权隔离和单 worker 云附件 `1/2/1/2` 均获接受。短时共享 session 锁竞争修复已用固定 `1f78fdfa` 和 MemoryStore 消费验证。app 审查另发现已开始的阻塞 SecretStore 读取在 5 秒取消后仍可能持锁，由 app 继续修复，本次证据范围限于 MemoryStore。

supervisor 自身 SIGKILL、完整团队 J1/API3、macOS/Windows 双平台、N−1 和原生 GUI 继续开放。后续复验等待安全 supervisor 与完整状态的固定候选。

### 原始 300 秒团队租约复验

固定 app `5d71f043cdeae629a97b7a6204cab6b22a48ddd8`、server `be6058ed200b85ec910df7d820bf5c8ba16241da` 和原独立 tarball。app 从 Git 归档隔离构建，debug 宿主 SHA-256 `ffc4259953fd505e569855ce434618e54956bbc3b573bb992d99116c52a75913`。两套 macOS arm64 MemoryStore 宿主各启动一个真实品牌 M152，见证器核对固定 app、guardian 和浏览器的进程归属。握手为 API2，常规协商仍拒团队 v2。固定 Worker 使用原 fixture 的注入入口读取实际 Unix 秒，未调用时钟控制，租约 TTL 与续租间隔仍为 300/60 秒。

只暂停目标 app，guardian 和独立团队宿主继续运行。目标无续约，独立实例完成 4 次续约并保持 CDP 可用。目标 CDP 在首次租约请求后 293.486 秒拒连，浏览器已回收，比原云到期点早 6.646 秒，符合 guardian 的提前停止预算与云到期后最多 5 秒的边界。原云截止未移动，暂停期间未发生 release。

恢复同一目标宿主后，旧 release 返回 409 `team_lease_lost`，Worker 处理耗时 32 ms。旧 claim 和同 attempt replay 均返回 409，旧 run 保留唯一使用记录。后继获得更高 fence、不同 instance 与 claim，独立实例继续存活。两个在线实例正常停止时，从 stop 请求到观察到 operation 完成分别约 187/191 ms，支持本轮收尾在 2 秒以内。两次 release 均返回 204，Worker 处理耗时 15/17 ms。

原日志的 `expiredReleaseHttpMs` 和 `releaseHttpMs` 记录驱动从 `harness.worker.fetch` 入口到返回的耗时，含响应副本处理，只反映 Worker 处理区间。stop 到 operation 完成的耗时由同条时间线上的 `localStopMs` 与 `observedPostStopOperationMs` 相加。

隔离团队运行目录内的合成标记在 guardian 停止后及云到期时均保留。app 恢复并处理旧租约后，标记已被移除，检查发生在测试夹具清理前。完整团队数据的原目录保留仍待产品路径验证。两 host 退出 0，监听与合成数据已清理。独立复核接受真实 300 秒、4 次独立续租及旧 fence 拒绝证据，无 Critical 或 Important。本次固定证据只覆盖 MemoryStore 下 guardian 正常运行的真实 TTL 子项。系统 Keychain、supervisor 自身死亡、完整 A2/J1/API3、原生平台和正式票继续开放。

### launchd 托管候选的真实 TTL 与双 worker 复验

固定 app `dee59b76170e6005d88e65f9cffb9fb3d0d4f5ce`、生产方证据 `062c1c3194e3efe5275da1c7088564764def9164`、server `be6058ed200b85ec910df7d820bf5c8ba16241da`。两端使用独立 Git 归档，debug 宿主 SHA-256 为 `ed2dc5c88077dee7c5139cc9970a19cb152d1a2736b7b24afa4531efd642cc34`，从系统内置卷运行逐字节相同的副本。沿用独立包 tarball 和 macOS arm64 的品牌 M152 build 0（`152.0.7977.140`）。隔离 MemoryStore 宿主的真实握手仍为 API2、无团队 capability，常规包协商拒绝团队 v2。以下为真实 REST/CDP 的 scoped 局部预览。

[macOS 见证器](../../test/real-app/macos-launchd-witness.mjs)按浏览器 PGID 定位当前用户 GUI 域的实际 launchd job，校验运行状态、job PID、固定 app 可执行路径及 transport 角色。原生工具核对 launchd 直属 guardian、app 直属 transport、guardian 直属浏览器、内核可执行路径和 CDP 枚举成员的 PGID。停止后要求 job 消失且该进程组排空。

真实租约 TTL 为 300 秒、续租间隔为 60 秒。Worker 读取实际 Unix 秒，驱动未调用时钟控制。只暂停目标 app，guardian 正常运行，独立实例完成 4 次续租并保持 CDP。目标 CDP 在首次租约请求后 293.774 秒拒连，约早于云截止 6.336 秒，launchd job 消失且进程组约早于云截止 6.321 秒排空。目标到期后恢复，旧 release 返回 409 `team_lease_lost`，旧 claim 与同 attempt replay 返回 409，原 run 仍只有一条实际 usage。后继获得更高 fence 及不同的 lease、instance 和 claim。隔离运行目录及合成标记在暂停时到期、恢复后以及后继停止后均保留。驱动核对原目录和标记的设备号及 inode，并对照标记字节，检查均先于夹具清理。

后继和独立实例的在线 stop 请求到观察到 operation 完成分别为 323/318 ms，release 均返回 204。两次在线 release 的 26/27 ms 和过期 release 的 33 ms 仅覆盖 `harness.worker.fetch` 及响应副本处理。该轮完整 stop 到 operation 完成的测量支持 2 秒收尾边界。

另用固定同一 app/server 运行一轮同组双 worker 正例。两个 start 的请求交叠约 860 ms，原 attempt replay 交叠约 73 ms，均为 200/200，context 和两项 generation 保持一致。两个真实品牌浏览器同时运行，CDP 各列出 7 个进程。Playwright 退出 0，按实际 start 核对两条 usage、4 条 signals 与 4 项本地附件，两组 claim 保持独立，最终两组浏览器退出且 launchd job 和进程组排空。空档案停止维持 `team_state_unsupported` 门禁。

两个验收驱动退出 0，宿主、Worker 监听和合成数据已清理。固定日志、构建输入和驱动归档随协调证据 manifest 交付。此阶段覆盖 macOS launchd 下的正常 guardian、真实 TTL 及一次双槽正例。guardian 强杀和双死采用生产方的单独证据。完整 A2/J1/API3、团队同步、Windows 原生 Job、N−1、系统 Keychain、桌面 GUI 和正式票继续开放。

### 重跑与生产方输入

[验收驱动](../../test/real-app/verify.mjs)接受运行中的真实 app 发现目录、真实品牌内核二进制和两份专用档案。个人报告从 app SQLite 只读核对，需要标准 Python 3。安装包验收可将同一 `test/real-app` 目录放入独立消费者并运行同一条命令。浏览器验收要求调用方提供自己启动的隔离 app PID 和进程见证工具。macOS 工具只核对 CDP 给出的隔离宿主浏览器。直属模式用于旧宿主，`--supervisor` 用于核对独立 session supervisor 的两级归属，`--launchd` 由托管候选的局部预览驱动使用。附件编排器以 `--supervised` 选择独立 session supervisor 模式。其他平台的等价工具接收宿主和两个浏览器 PID，确认两者同时存活且归属该宿主，再以 NUL 分隔依次返回 PID、真实可执行路径、PID、真实可执行路径及终止符。

```sh
cc -Wall -Wextra -Werror test/real-app/macos-process-witness.c -o "$AGILELYNX_J1_WITNESS"
node --test test/real-app/evidence.test.mjs
node test/real-app/verify.mjs --mode api2 \
  --host-pid "$AGILELYNX_J1_HOST_PID" --process-witness "$AGILELYNX_J1_WITNESS" \
  --app-data-dir "$AGILELYNX_J1_APP_DATA" --kernel "$AGILELYNX_J1_KERNEL" \
  --major 152 --build 0 --chromium 152.0.7977.140 \
  --profile tw1-close-a --profile tw1-close-b --cli-baseline
```

`--probe` 只做握手、品牌内核探针及只读档案检查，API3 还核对 `GET /context` 和 scoped 档案列表。结果仅给空闲档案数和已有基线数。用 app 公开 `test-util` 的 `MemoryStore` 再次启动临时真实后端验证，API2 检出两份空闲 M152 档案且无基线，API3 在握手处按预期拒绝。测试宿主和数据已移除，包构建无需 app。

`--mode personal-api3` 使用个人档案名，`--mode team` 另需 `--workspace`、`--group` 与两份档案 UUID。团队附件由 app 在本地批准专用 `--output-root`，驱动将 reports 和 signals 的 usage ID 分别与 worker 实际收到的 start usage ID 对照，再核对附件就绪和下载字节。隔离故障控制方可用 `--fault-control-dir` 和 `--expect-code` 复验。驱动固定原客户端后写入 `ready.json`，生产方执行动作并将同一 nonce 写到 `applied`，驱动对原上下文执行 `--fault-operation list|start`。控制目录只持测试同步标记。

历史默认门禁实例的 `GET /api/v1/context` 返回 503 `team_disabled`。固定隔离宿主已交个人 scoped 局部入口，握手继续为 `apiVersion:2`。完整验收待 app 公告 API3 握手并交团队同组实际 start usage、`GET .../runs/{id}/signals`、附件 register/download 和可自动触发真实团队回环断线、撤权、切号的控制入口。App 的真实报告、同步、官方内核与系统权限证据按 J1 单独补齐。

工程继续自动执行已具备入口的双 worker、基线、退出码、signals 和附件。外部输入为第二个同品牌大版本 N−1、Windows 可执行测试环境与对应品牌产物，以及真桌面 GUI/系统权限窗口。只有原生 GUI 体验和实际系统批准需要现场人手；普通命令和断言由工程运行。

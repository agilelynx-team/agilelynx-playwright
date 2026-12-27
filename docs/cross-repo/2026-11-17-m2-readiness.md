# 2026-11-17 · M2 Task 10 候选检查与验收缺口

**结论：本地候选检查、pack 与安装包消费测试通过；Task 10 / M2“随时可发”未完成。** 本表记录 2026-11-17 候选，当时未授权提交/push；2026-11-19 已授权并完成定价 B 提交/push，本表等继承文档同步见[迁移结果](codex-migration-result.md#本地变更同步2026-11-19)。tag、部署、发布及公开操作仍不在包仓授权范围。契约与发布条件见 [AGENTS.md](../../AGENTS.md)，任务步骤见[原计划](../plans/2026-10-30-m2-playwright-package.md#task-10-文档消费者示例对真应用验收与发布准备)。

## 候选身份

| 项目 | 值 |
|---|---|
| 环境 / 工具 | macOS 26.6.2（25G83），Darwin 25.6.0，arm64；Node `22.16.0`、npm `10.9.2`、TypeScript `5.9.3`；`@playwright/test`、`playwright`、`playwright-core` 均 `1.64.1` |
| branch / HEAD | `feat/m2-package` / `55cfed992e79330a72ac20d9f725a4dfe889a18e` |
| 源码范围 | 本表只标识 2026-11-17 的本地候选及当时未提交的 README；后续定价 B 工作树不属于此 tarball，未重新 pack，未正式发布 |
| 输入指纹 | 55 个已跟踪的源码、测试、脚本、schema、包元数据及构建/测试配置文件；按相对路径排序，将 `path + NUL + SHA-256 + LF` 串联再取 SHA-256：`5c88a61fb61de8f95e8b166e6dc3763ad8aae73a1f536d513aac0f978d87798b` |
| package-lock.json SHA-256 | `a32910669c729ab9b83664d601d6cdb70d79f9ad50f963dc0de8bfc19de5c782` |
| 打包 README SHA-256 | `9e08bde61d353ce2b6ec9b6c0571eab691fe84e615df80da5ffc9b4e8c696dab` |
| 包标识 / 文件名 | `@agilelynx/playwright@0.1.0` / `agilelynx-playwright-0.1.0.tgz` |
| 大小 / 文件数 | 压缩 39,009 bytes；展开 118,183 bytes；29 files |
| tarball SHA-256 | `688de2d4e2664aaee23f500dd1c39e3211bbc3077019d257d12080ae4dda0643` |
| npm SHA-1 | `da068d402346479d858b09fd983e91b0b72bf5fd` |
| npm integrity | `sha512-OE3aX6zPpCqNmcWtY/5ch5nLh6ZG8BkAnZKi8fNi4cpdjxe7PbxK89unCwj5FXvGTDrHQB5aq4BImQnow/egdw==` |

文件清单：`CHANGELOG.md`、`LICENSE`、`README.md`、`package.json`、`schema/env-spec.schema.json`；`dist/` 下 `cli`、`client`、`discovery`、`env-spec`、`errors`、`fallback`、`index`、`layers`、`meta`、`reporter`、`session`、`storage` 各自的 `.js` / `.d.ts`。不含源码、测试、私有配置或验收材料；导出、bin 和依赖声明以 [package.json](../../package.json) 为准。

## 最终本地检查

以下命令均退出 0。浏览器为 Playwright 自带 Chrome for Testing / Headless Shell `156.0.8078.4`（revision 1248），FFmpeg revision 1013；不计作 Agilelynx 的 N / N−1。浏览器缺失导致的早期 CLI 测试失败已由安装与完整重跑解除。

| 命令 / 检查 | 结果与范围 |
|---|---|
| `npm run build`；`tsc --noEmit -p test/types` | JS / 声明构建、源码导出类型 PASS |
| `playwright install chromium` | PASS；安装上述测试浏览器 |
| `npm test` | 11 files、167/167、0 skipped，4.95 秒；包括启动 Chromium 的 CLI 单测 |
| `npm run test:e2e` | 47/47，6 workers，25.7 秒；假本地 API + 测试 Chromium / CDP |
| `npm run lint:words` | PASS；措辞 15 files / 1 条既有豁免，品牌 7 files |
| `npm pack --json` | PASS；prepack 自动构建，产物身份见上表 |
| 消费者 `npm install --offline --ignore-scripts --no-audit --no-fund <tarball>` | 实际解包安装；工具复用本地依赖，不证明公共 registry 全新安装 |
| 消费者 `node imports.mjs`；`tsc -p tsconfig.json` | 主入口、reporter、schema 导出/实体路径、Playwright 重导出、fixtures 与配置类型 PASS |
| 文件清单 / 字节 / bin 检查 | 29 项与 tarball、安装内容、构建逐字节一致；所有 export 目标存在，CLI 链接/shebang 正确，无参数按用法错误退出 2；零 runtime / bundled dependencies |
| 消费者 `playwright test -c playwright.config.ts` | 1/1，1 worker，398 ms；显式 fallback，页面、viewport、mode 正确；缺失测试 app 时 reporter 仅警告 |
| 文档 / 工作树检查 | 链接目标、入口 ≤200 行、路径/品牌规则及 `git diff --check` 通过；源码和依赖输入指纹不变 |

原始日志与脚本保留在本地忽略产物中：`unit-current.log`、`e2e-current.log`、`consumer-e2e-current.log`、`inputs-current.json`、`verify-artifact.mjs`。本地测试不代替真应用、GUI、双版本或断网验收，也不证明 Node 最低版本及 Windows / Linux 当前候选已重验。

## 未齐验收与外部输入

app 环境依据：`agilelynx-app` 的 `docs/cross-repo/2026-11-17-m2-readiness.md`（2026-11-17；HEAD `d6c8a5cbba4d9b640c50973a4eb3b7e04fd1f80b`，未提交）。API2/auth 及 M152 dev / build 0 / `152.0.7977.140` probe 有效；只有一个内核，档案、基线、票均为 0。完整探测、鉴权与环境证据由该来源维护，包未独立重跑。

| 项目 | 状态 / 下一步责任 |
|---|---|
| ① 双版本 × 双档案，`workers=2` | 缺第二个同品牌大版本及可用两档案；app 提供 major/build 与消费窗口，包执行；若 N−1 用 dev 构建须注明来源 |
| ② GUI「测试报告」两次运行 | app 核对档案、构建号及详情；自动检查或 mock UI 不能代替 |
| ③ `baseline save` + `freshStorage` | 缺钥匙串现场确认、测试档案与基线；app 准备环境，包按 README / spike 范围验收，只记录数量 |
| ④ TTL 内断网 | 缺本地 issuer 配置和有效票；app / server 准备，app 牵头网络切换，包协同本地站点测试 |
| 消费者示例 | app 维护 `examples/playwright-basic/README.md` 原验收表；依赖声明真实 npm 范围，发包前可在独立项目安装本候选；不以单 worker fallback 结果填写真应用 PASS |
| tag / 跨平台 | 本地 `git tag --list` 无输出，未创建 tag；Windows / Linux、Node 最低版本未重验，需对应授权与环境 |

①③历史仅有部分 PASS 摘要，②待 GUI 重做，④历史包侧结论归 app 验收；均不足以关闭当前双版本 / 新示例矩阵。历史证据按需查[迁移预检](codex-migration-preflight.md#task-10)。

app 的 headless 只读检查后已停，旧发现端口不可用。现场输入齐备后协商新的消费窗口；包不启动第二套 app、不写 app 仓。M2K / K1 不据此核销。

## 档案付费墙消费影响（2026-11-19）

产品目标与定价唯一来源为 `agilelynx-app` 的 `PLAN.md` T4/T11。每设备计数、到期保留数据并锁定超额档案启动已由 owner 决定；已授权实施范围、P1/P2 候选及 p2.1 消费验证统一维护在[定价 B 执行计划](2026-11-19-pricing-b-implementation.md)，替代此前仅文档核对状态及旧“存量全可启动”建议。

本表产物和 Task 10 证据仍对应 2026-11-17 的 `55cfed9` 候选；后继 P1/P2 源码未重新 pack，新候选打包仍待收尾。新回归或 mock 不关闭现场缺口，不改变发布状态。app 示例继续由 app 维护，双版本的合法档案准备与实际消费窗口须由 app 确认。

## 2026-11-29 · 真应用单版本后继证据

后继包候选已本地 pack 并以独立消费者复验真实 app API2 / 品牌 M152 dev。固定 app 源码 `199228d9` 的隔离宿主复验通过。复验覆盖两份隔离档案的 CLI 基线、两轮两 worker 浏览器实际相交和可执行路径、基线外状态清理、逐项持久化报告与附件，以及故意失败退出码。环境、产物摘要与可重跑入口统一维护在[本批回执](2026-11-28-team-workspaces-implementation.md#tw1-close-20261129)。上文 11-17 tarball 仍为历史产物。Task 10 后继结果和缺口见下节。

## 2026-12-02 · main 候选与最低运行环境

`main` 合并提交 `95d26252d3dbb51f5676efe048a0571d2ace765c` 与其功能分支父提交的树均为 `d3d57be873fea87b220ce4b0872b644282ce34bd`。沿用合并树的构建、254 项单测、50 项集成、42 项定向检查和既有真应用证据。从该提交的 Git 归档执行 `npm ci --offline`、`npm pack --offline --json`，产物与[已验的 36 文件 tarball](2026-11-28-team-workspaces-implementation.md#tw1-close-20261129)逐字节一致，SHA-256 `965fc3754f10b0a6a3730006f501afd8da24c81a39084c0891fd7f1a03cd35aa`。

macOS arm64 独立消费者以 Node `20.19.0`、npm `10.8.2`、`@playwright/test` `1.64.0` 通过 `npm install --ignore-scripts` 安装候选，核对全部 36 文件、主入口及 Playwright 重导出、reporter、两版 schema、CLI shebang/用法退出 2 和 TypeScript `--noEmit`。Playwright 自带浏览器的 fallback smoke 与隔离真应用 smoke 各 1 项通过。真应用使用固定 app `dee59b76170e6005d88e65f9cffb9fb3d0d4f5ce` 与 server `be6058ed200b85ec910df7d820bf5c8ba16241da`，真实 API2、MemoryStore、品牌 Agilelynx dev M152 build 0（`152.0.7977.140`）。用 CDP 浏览器 PID 核对 app 子进程及精确内核路径，合成页面测试通过。宿主和 Worker 正常退出并释放监听。

Task 10 个人 dev 票断网子项通过。App 固定实现 `67721055d5be6a27ef049ca1c3cda43344c4569d`，消费指引与生产方验收见 app `2e7b53d` 的 `docs/cross-repo/2026-12-02-personal-issuer-host.md`。Server 固定 `5f6588125c258a0224a3f6e66e8f8f4f4f16e958` 的 `dev-issuer-http-v1`，夹具协议见该仓 `docs/cross-repo/2026-12-02-dev-issuer-fixture.md`。两端来自 Git 归档，app 使用 `serve-fixture --fixture-ticket-source server`、MemoryStore 和真实 API2。独立 tarball 消费者用 Node `20.19.0`、Playwright `1.64.0` 和品牌 Agilelynx dev M152 build 0，验证代次 `0` 服务端票，墙钟 TTL 40 秒、续票点 20 秒。

两种模式各 4 次真实 Playwright 启动全部退出 0，以 CDP 核对精确的内核路径和宿主归属。切断 issuer 链路后，已经在线的浏览器仍能访问另一个回环站点。续票前重新启动，两端续票计数均为 0。到续票点，断连为中继尝试/转发/issuer 接收 `1/0/0`，`unavailable` 为 `1/1/1`、原服务返回 503。两种模式都保持原票截止时间，以缓存票正常启动并显示续票失败提示。恢复链路后，后继运行遵守退避且无新续票请求。断连模式等待自然到期后，原 issuer 返回 401，包收到 `ticket_unavailable` / `registration_required`，Profile 停止且无残留实例。两套宿主、进程组、回环监听和合成目录均清理。独立中断负控在缓存阶段后向驱动发送 `SIGTERM`，驱动退出 1，所有自有监听和目录已清理。

复跑入口为 [包侧验收驱动](../../test/real-app/dev-issuer/run-fixture.mjs)。从固定 server 归档安装锁定依赖，从固定 app 归档以 `test-util,dev-seed` 构建 debug 宿主。将 `test/real-app/dev-issuer` 放在独立 tarball 消费者内，编译[进程见证器](../../test/real-app/macos-process-witness.c)。以 Node 22 启动驱动，传入固定 `--server-dir`、`--app-bin`、`--kernel`、`--witness`、`--consumer-node` 与 `--playwright-cli` 绝对路径，分别运行 `--mode disconnect --ttl 40` 和 `--mode unavailable --ttl 40`。只向 issuer 子进程传递 `AGILELYNX_DEV_ISSUER_SEED_FILE` 的既有 dev 文件路径。证据保留两端计数、公开时钟元数据及断言结果。300 秒团队租约、official、完整 K1 和生产仍按各自证据验收。

盘点的同品牌开发产物均为 M152，两个匹配路径的可执行字节相同。Task 10 双版本仍需 app/内核责任方交付独立的同品牌 N−1。Windows 真应用链需要 Windows runner、对应品牌产物与固定宿主。正式票、系统钥匙串、原生报告 GUI 和正式消费者示例由 app 按原验收表记录。完整团队 J1 另等 A3/A4 固定候选及完整 API3 capability。

## 2026-12-02 · API2 续票定向消费

固定 `agilelynx-app` `5c8469374f0eb815ddbc61ae19381c65de0fe658`。生产方入口为 `docs/cross-repo/api2-renewal-vectors.md`，同目录 JSON 的 14 条实测响应 SHA-256 为 `84cff99649aff16711b11de4f5c5a6551f30043b2b00efba80f9d9af22c6aff5`。从独立 Git 归档用 `test-util,dev-seed` 重跑 `api_renewal_vectors`（1 项）与 `guard_routes`（8 项）。真实 API2 路由与回环合成 issuer 重新生成完全相同的响应。隔离时钟和请求门闩覆盖回拨、同库重开、到期不复活，以及验码完成后旧 issuer 401 晚到。生产方测试核实两次退避期间 issuer 只有首个请求，退避期结束或新账号取票才发后继请求。测试止于取票阶段。

沿用 `ce7e28d` 的同一 tarball，核对 36 个安装文件，在 macOS arm64 / Node `20.19.0` / Playwright `1.64.0` 验证。真路由上的安装包 `doctor` 验码前退出 1 并提示注册，验码和迟到 401 后退出 0，无注册提示。回环回放逐条送出 14 份原始响应，`AppClient` 一次请求读入每条向量，看到 `retryAt=30300`、到期后字段缺省、验码后 `needsRegistration=false` 且旧响应未覆盖。已核对 503 的「300 秒后重试」和「1 秒后重试」提示。安装包 Playwright fixture 回放 `502 / ticket_unavailable / other` 时，即使配置允许 fallback，也只发一次 start，显示通用提示，退出 1 且未进入测试体。

复跑时在固定 app 归档中令 `AGILELYNX_RENEWAL_NODE` 指向 Node `20.19.0`，`AGILELYNX_RENEWAL_DOCTOR_CLI` 指向独立安装的 `dist/cli.js`，运行 `cargo test --locked --features test-util,dev-seed --test api_renewal_vectors --test guard_routes`。将[回放驱动](../../test/real-app/api2-renewal-vectors.mjs)复制到独立消费者根目录，用该 Node 运行，传入 app 归档中的向量文件与上列 SHA-256。回放使用向量原始 body。包的 API2 类型、提示和运行时代码沿用现有实现。旧格式 429/503 迁移、原生凭据或 GUI，以及 official / Windows 不在这 14 条消费向量内。

## 2026-12-02 · 个人基线期限与 worker 收尾

固定 `agilelynx-app` `fd906ba348301a0728275697cc88476065d53a80`。契约见该提交的 `docs/cross-repo/local-api-shape.md`「GET / PUT baseline」，文件事务与复跑入口见 `demo/README.md`「M2F-E」和「基线请求期限」。从 Git 归档重跑生产方基线定向测试，包含真实回环 REST、取消后不晚写和 35 秒墙钟用例。

原 tarball 在 Node `20.19.0` 下消费固定 app 库的真实路由。四条 API2 / 个人 scoped GET、PUT 在 35.008–35.015 秒返回完整 `503 keychain_timeout`，无 `Retry-After`。两条提前取消的 API2 请求显示 `app_timeout`，另一档案同库 PUT 用时 11 ms。放行旧读取后原内容与 `savedAt` 一致。两路基线缺失为 `404 baseline_missing`，两路坏 PUT 和单键 claim 为 `400 invalid_request`。个人 scoped 使用直接预览传输，app 的真实握手保持 API2。包的正常 API3 客户端期限与 claim 编码另由合成测试核对。

worker fixture 的外层计时由 240 秒调整为 290 秒，为一次 `freshStorage` 基线 GET 增加 50 秒。普通 REST 仍为 50 秒，start 仍为 75 秒，start 重试截止计算仍按原预算。定向回归检查 GET 失败保留原错误并等一次 stop，CLI PUT 超时退出 1、停止 Profile 且无保存成功输出。这项外层余量用于基线读取消费，独立于 app 的 35 秒凭据读取预算。

[安装包的慢响应对照](../../test/real-app/baseline-worker-budget.mjs)使用合成本地 HTTP，经过 Playwright 实际 worker 计时。两版各发两次 start、一次基线 GET、一次 stop。旧包在 240.622 秒被 fixture 计时截断，stop 未完成，基线错误被覆盖。修订包在 244.671 秒完成 stop，保留 `keychain_timeout`，测试按预期退出 1，全程无 fallback。修订 tarball SHA-256 为 `ecf6995a373fb4440f31fcb7f4113b23a9d0cc4e3327a4884a67e1a291101640`。该对照覆盖慢启动后的明确业务错误与收尾，完整 API3 握手和系统钥匙串仍按原门禁验收。

## 2026-12-02 · T5 实际语言消费

固定 app `1609957a04afa115c4e5f1d5fecf4e59a5bdb0ae`、生产方证据 `4229cabf2a3f389e27ef486a0d32c0b9f849b6c6` 的 `demo/README.md`「T5 实际语言覆盖与撤销」、server `34f0edc4b3f31936f32294c03459b3a5907593b9`。使用 `fd4b3ae` tarball、Playwright `1.64.0`、macOS arm64 MemoryStore 和 Agilelynx dev M152 build 0 (`152.0.7977.140`)。个人 Playwright 用 Node `20.19.0`，编排和 Team scoped 探针用 Node `22.16.0`。两端源码从独立 Git 归档构建，launchd 宿主在系统卷执行同字节副本。首个文档请求由独立回环 HTTP 站点记录，Env Spec 无 `extraHttpHeaders`。

- **真实个人 API2**。安装包的 Playwright fixture 分别在已有和缺少 `selected_languages` 的专用 Profile 上运行 `ja-JP → fr → 省略`。核对实际 start JSON 和页面 `navigator.language`、`navigator.languages`。首请求依次是 `ja-JP,ja;q=0.9`、`fr`、`en-GB,en;q=0.9`。省略恢复原请求语言。M152 会按恢复值重新生成缺少的选中语言。另在一次日语后只修改选中语言为 `de-DE,de`，下轮省略时保留改动，首请求 `de-DE,de;q=0.9`。8 次退出 0，均见证实际浏览器可执行路径、Profile 停止和 CDP 关闭。
- **真实 Team scoped 预览**。安装包读取 v2 Env Spec 并构造 start 与页级设置，显式 scoped 客户端使用真实回环路由。握手仍是 API2 且无团队 capability，包的常规协商仍拒绝 v2。相同 Profile 的无覆盖对照、日语、法语、省略共 4 个独立实例与 claim，页面语言和首请求分别匹配 `zh-CN,zh;q=0.9`、`ja-JP,ja;q=0.9`、`fr`、`zh-CN,zh;q=0.9`。逐次确认 `team_state_unsupported` 的停止结果、CDP 关闭和 launchd job 排空。

两套宿主、Worker、合成站点及私有运行目录均清理。复跑用[定向驱动](../../test/real-app/locale/verify.mjs)，将 `test/real-app/locale` 与同级 `macos-launchd-witness.mjs` 放入独立消费者。用 Node 22 运行，传入固定 `--app-bin`、`--server-dir`、`--kernel`、`--witness`、`--node` 和 `--playwright-cli` 绝对路径。包运行时代码和 schema 未变。证据范围限本机 dev 与 Team 预览，完整 A3/J1、Windows、official 继续开放。旧单字段记录的原 `selected_languages` 值未知，实测仅确认 M152 按恢复值重新生成该字段。产品尚未发布，无存量用户。

### 2026-12-05 · T5 Windows 时区

生产方固定 `agilelynx-app` `0e8156c7303c434714072628ae5337a090d9fa9d`。依据 `PLAN.md` T5、`docs/cross-repo/local-api-shape.md` 的 start 请求（SHA-256 `2b676cc74a81b163d94eb4893deb020f4970b3d5cf92828a2b693e5c05ec5adb`）和 `docs/superpowers/plans/2026-12-04-profile-checkpoints.md` 的 Windows 执行回执 W1。Windows 品牌 dev M152 实测触发从进程 `TZ` 到页级 CDP 的翻转。App 集成提交 `b05eba1` 和回执 `495cffd` 保留这项决定。包沿用现有 `runtime` 请求及页级重放，弹窗首段边界见 [Env Spec 用法](../../README.md#env-spec)。

[包侧回归](../../test/e2e/fresh-storage.spec.ts)使用 macOS arm64、Node 22.16.0、Playwright 1.64.1、Chrome for Testing 156.0.8078.4 与合成本地 API。以未设置覆盖的实际浏览器为对照，核对 start 请求、`page` fixture 首段脚本、链接弹窗重放后时区及原清页行为。七项定向集成检查通过。隔离移除 CDP 时区命令时，首段断言失败。单独移除新页事件重放时，弹窗断言失败。Windows App + 品牌 M152 + 安装包的当地联验仍待执行。

## 2026-12-05 · 包侧收尾候选

包运行时固定 `dd085c2fe4b7e84d207dab22a66acb693cdfea9c`。独立审查发现项目级关闭时，文件内 `test.use({ trace })` 产生的原生 ZIP 可能漏登记。回归先证实 ZIP 存在且登记为空，再用当前测试实际生效的 `trace` fixture 修复，核对声明的完整摘要、worker 归属、普通失败状态及原退出码。修复复核无新增 Critical 或 Important。

macOS arm64、Node 22.16.0、Playwright 1.64.1 的构建、354 项单测、67 项全量 E2E 和措辞守卫通过。保留历史 CDP 失败与诊断记录。固定 Git 归档经 `npm ci --offline` 和 `npm pack --offline` 得 87,668 字节的独立 tarball，SHA-256 `51aee40194ce0425c4f5555fefe5d7be9f643fd9d2e7725887174e10168c430c`，安装的 56 个文件逐字匹配。在 Node 20.19.0、Playwright 1.64.0 验证已安装导出、两版 schema、TypeScript 类型、CLI shebang 和用法退出码 2。真实 App 和 M152 的运行见 [D3 固定 D2 包侧复验](../plans/2026-12-05-raw-trace-registration.md#固定-d2-的包侧复验)。

首次远端 Windows CI 在固定存档向量摘要检查失败。用 `core.autocrlf=true` 独立检出复现同一 CRLF 摘要。Git 属性固定已分发 JSON 向量以 LF 检出，恢复生产方原字节，预期摘要与原断言沿用。Windows 检出等效回归的 14 项存档单测通过。

## 2026-12-27 · `@agilelynx/playwright@0.1.0` 公开发布与仓库转公开（承接 2026-12-26 对齐与 2026-12-20 LF 修正）

- **Windows CI LF 检出（2026-12-20）**：`.gitattributes` 补充 `CLAUDE.md`、`schema/*.json` 与 `scripts/banned-words.txt` 固定 `eol=lf`，修复 `windows-latest`（`core.autocrlf=true`）将 `CLAUDE.md` 检出为 CRLF 导致的入口指针字节断言失败，并保持已分发 schema 与词表跨平台字节一致。
- **正式发布与 `publishConfig`（2026-12-27）**：owner 取消 `0.1.0-preview.1`（2026-12-26）并批准将 `agilelynx-team/agilelynx-playwright` 转为 **Public**、向官方源 `https://registry.npmjs.org/` 发布 `@agilelynx/playwright@0.1.0`。`package.json` 的 `publishConfig` 固定 `"access": "public"` 与 `"registry": "https://registry.npmjs.org/"`（防止误发镜像）；`"provenance": true` 待后续接入 GitHub Actions OIDC 发布工作流时再开启。

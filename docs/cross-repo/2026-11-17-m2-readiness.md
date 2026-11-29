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

后继包候选已本地 pack 并以独立消费者复验真实 app API2 / 品牌 M152 dev。固定 app 源码 `199228d9` 的隔离宿主复验通过。复验覆盖两份隔离档案的 CLI 基线、两轮两 worker 浏览器实际相交和可执行路径、基线外状态清理、逐项持久化报告与附件，以及故意失败退出码。环境、产物摘要与可重跑入口统一维护在[本批回执](2026-11-28-team-workspaces-implementation.md#tw1-close-20261129)。上文 11-17 tarball 仍为历史产物。Task 10 的 N−1、两次报告原生 GUI、系统钥匙串/正式环境及 issuer TTL 断网待验，app 自有示例的正式验收仍由 app 记录。包侧普通测试已自动执行。

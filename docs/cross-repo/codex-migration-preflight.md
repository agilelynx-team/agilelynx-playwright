# Codex 迁移前置核查

调查日期：2026-11-10。对象：`agilelynx-playwright`，分支 `feat/m2-package`，HEAD `55cfed992e79330a72ac20d9f725a4dfe889a18e`。调查开始时工作区干净。本报告是有日期的证据快照；后续状态继续维护在原计划、决策和验收记录中，不在这里另建持续待办。

结论：Task 1–9 的主要实现、测试与交付提交均在仓内，Task 10 尚不能判定闭环。包的 `0.1.0` 元数据已具备，但 npm 发布、仓库公开、示例公开及“随时可发”验收是不同事实。Env Spec schema 与 app 的副本、41 条向量一致；定义权迁移仍受“包仓转公开后”的既有条件约束，不能因为本仓分发 schema 就宣布条件已经满足。

本轮已确认的方向为 Claude 退出维护、由 AGENTS 承接维护入口，以及 M3/M4 → 0.1.0 发布 → 60 天 G0。这里只准备迁移内容，不创建正式入口、不修改业务与现有台账、不提交、推送或发布。

## 1. 职责与技术结构

本仓负责 `@agilelynx/playwright` 的 fixtures、reporter、CLI、Env Spec TS 校验与 JSON Schema 分发；经应用本地 REST 启动 Profile，再通过 CDP 使用持久默认 context。应用负责内核、Profile、许可、基线存储及运行记录。包不直接承担这些应用能力。

| 层次 | 本仓依据 | 职责 |
| --- | --- | --- |
| 包与入口 | [package.json](../../package.json)、[src/index.ts](../../src/index.ts) | TypeScript、ESM、零运行时依赖；导出 fixtures、Playwright 导出项、类型、独立 reporter 与 schema；提供 `agilelynx` CLI |
| 契约与发现 | [env-spec.ts](../../src/env-spec.ts)、[discovery.ts](../../src/discovery.ts)、[client.ts](../../src/client.ts)、[errors.ts](../../src/errors.ts) | Env Spec v1；发现本地 API、版本握手、REST 与错误归因 |
| 会话与存储 | [session.ts](../../src/session.ts)、[layers.ts](../../src/layers.ts)、[storage.ts](../../src/storage.ts)、[fallback.ts](../../src/fallback.ts) | 按 `parallelIndex` 选 Profile；运行层重放、基线恢复、显式 fallback |
| 输出 | [reporter.ts](../../src/reporter.ts)、[meta.ts](../../src/meta.ts)、[cli.ts](../../src/cli.ts) | 运行与信号回写；`baseline save`、`doctor` |
| 测试与 CI | [vitest.config.ts](../../vitest.config.ts)、[playwright.config.ts](../../playwright.config.ts)、[CI](../../.github/workflows/ci.yml) | Vitest 单测；假本地 API + Chromium CDP 集成；Ubuntu/macOS/Windows CI |

当前包要求 Node `>=20.19`、`@playwright/test >=1.64.0 <2`、应用 `apiVersion >=2`。这些以 `package.json`、README 和实现为准，不能照搬旧计划的 Node `>=20` 或设计草案的 Playwright `>=1.5x` 占位值。CI 使用 Node 20，安装 Chromium 后运行单测和集成测试；并非所有名为“单测”的测试都不启动浏览器。

## 2. 真相源与现有入口

本仓及适用上级未发现 `AGENTS.md`、`AGENTS.override.md`、`CLAUDE.md`、`GEMINI.md` 或本仓局部规则入口。可访问的本项目专属 Claude memory 目录为空，没有可迁移的 memory 文档；未扫描其他项目聊天、凭据或应用私有运行数据。未来 AGENTS 应由有效契约和实现规则组织，不是对不存在的旧入口做重命名。

| 信息 | 真相源与使用方式 |
| --- | --- |
| 本包当前行为 | [README](../../README.md)、[代码](../../src/index.ts)与对应测试；差异仍须对照设计，不把实现自动等同于新决策 |
| 包设计与实施依据 | [设计](../specs/2026-10-30-m2-playwright-package-design.md)、[计划](../plans/2026-10-30-m2-playwright-package.md)；文首声明本仓为准、迁入来源 app `03b69ea`，但部分内容已过时，见第 7 节 |
| 存储恢复方案与历史实验 | [freshStorage spike](../spikes/fresh-storage.md)；一次性实验脚本未提交，结论和预算可查 |
| schema / 向量来源 | [SOURCE.md](../../test/vectors/SOURCE.md)、[schema](../../schema/env-spec.schema.json)、[向量](../../test/vectors/env-spec-vectors.json) |
| 应用本地 API | `agilelynx-app` 的 `docs/cross-repo/local-api-shape.md` v1；以 app 实现为准，包消费该契约 |
| Env Spec 定义权条件 | `agilelynx-app` 的 `docs/superpowers/specs/2026-10-30-m2-app-design.md` §3.1、§10 |
| 联合发布与里程碑 | `agilelynx-app` 的 `PLAN.md` §6、`docs/decisions.md` 2026-11-01“发布时刻合并”及 2026-11-02“双平台同发”；当前任务确认 M3/M4 在发布和 G0 之前 |
| 原有缺口与验收记录 | `agilelynx-app` 的 `docs/open-items.md`（M2K、M2F-D/E 等）、`examples/playwright-basic/README.md`、`demo/README.md` 的 M2 验收节 |

本次 app 文件读取基线为 `d6c8a5cbba4d9b640c50973a4eb3b7e04fd1f80b`；所核对的核心契约、决策及示例验收文件与该提交一致。app 会话中的未提交入口或预检报告不作为本包契约来源。跨仓来源用仓名、仓内路径与版本标识，保持可移植性。

## 3. 实施进度与 Task 10 验收

### Task 1–9

下表证明实现已落地及测试存在，不表示逐项重新完成原计划全部步骤；旧计划中的未勾选框也不能独立证明“尚未实现”。

| Task | 实现与提交证据 | 验证范围 |
| --- | --- | --- |
| 1 骨架、CI、措辞守卫 | `0990172`；配置、LICENSE、CI、scripts 已在仓内 | 本次类型检查与守卫检查；未查远端 CI 最新状态 |
| 2 Env Spec | `50bc8ae`、`affd1cb`；校验器、schema、41 向量 | 本次 `env-spec.test.ts` 54 项通过，含向量与键集合检查 |
| 3 本地客户端与错误 | `9638733`；发现、客户端、错误、fake app | 本次 client 26 项、keychain-timeout 12 项通过；仅假 API |
| 4 运行层 | `0ebcabf`；`layers.ts`、`test/e2e/layers.spec.ts` | 本次 goto 单测通过；CDP 集成未重跑 |
| 5 会话与 fixtures | `78bc1db` 及后续修复；`session.ts`、`index.ts`、fixtures 集成测试 | 本次导出面与类型检查通过；worker/popup/crash 真浏览器路径未重跑 |
| 6 fallback | `2501d62`、`245a861`；会话与 fallback 实现 | 本次允许/拒绝 fallback 错误分类测试通过；浏览器集成未重跑 |
| 7 freshStorage | `c3f8126` 及后续修复；spike、storage 实现、集成测试 | 本次 storage 单测 3 项通过；50 次恢复与跨 origin/popup 集成未重跑 |
| 8 reporter | `bd9efe4`、`1672d75`；批处理、收尾上限、错误截断、集成测试 | 本次 reporter 单测 22 项通过；真应用运行页未验 |
| 9 CLI | `9e33804` 及后续修复；baseline save、doctor、相关测试 | 本次保存命令单测 3 项通过；需 Chromium 的 `cli.test.ts` 未运行 |

spike 的 2026-10-31 历史结论是采用临时页拦截请求后恢复 localStorage；原 CDP 免导航方案失败。历史 CI run `41089394146` 记录 Linux 约 298 ms、Windows 约 651 ms 的均值，之后调整 CI 预算。这是既有实验记录，不是本次性能测量或当前三平台 CI 全绿证据。

### Task 10

协调核对 2026-11-10：历史摘要曾报 ①③ PASS、②交本机重做、④包侧已证并归 app 验收，但完整可复核回执缺失。以下保留摘要的证据强度，不把它改写成正式完成判定，也不将回执缺失说成从未执行。

| 项目 | 历史记录与本次查见事实 | 当前可下结论 |
| --- | --- | --- |
| 文档、0.1.0 元数据 | `5073609` 已落 README、CHANGELOG、版本；后续有 UI 名称与提示修正 | 已落地；发布另算 |
| ① 两个 Env Spec、workers=2 | 历史摘要报 PASS；没有完整环境/两次结果回执。app 新示例仅有 M152 验收占位行；review 提交 `07f4413` 明记两个大版本等待第二个内核 | 仅能记录历史部分通过；不能证明 N/N-1 × 两个 Profile 完整通过 |
| ② 应用运行页、Profile 与构建号 | 历史摘要明确交本机重做；app `c8dfc9c` 记录真实验收发现并修复残留运行和内核版本信息等问题 | GUI 目视及重做回执未闭环；API/单测不能替代 GUI 目视 |
| ③ baseline save + freshStorage | 历史摘要报 PASS；源码、单测、spike 和集成用例存在 | 历史部分通过；缺完整真应用环境/结果回执，本次未重跑 |
| ④ TTL 内断网 | 历史摘要称包侧已证，归 app 验收；app `demo/README.md` 记录 K1/dev 的 TTL 内启动及续票失败仍可启动 PASS | 仅证明该 app 历史测试范围；不能扩写成当前示例整套测试已断网全绿 |
| 新示例 mac 验收 | `examples/playwright-basic/README.md` 验收记录仍“待填”；`07f4413` 同样记为后续项 | 消费者示例验收尚无正式完成记录 |
| 打包与 tag | 历史摘要记 `597ed80` 上 `npm pack` 干跑共 29 文件、无运行时依赖；本次未重跑 pack；本地 `git tag --list` 为空 | 历史打包准备有记录，当前 HEAD 打包与发布 tag 未获完整证据；本地无 tag 不证明远端也无 |
| app 原 spec/plan 改指针 | app 同名两文件仍保留全文，并有 11 月 1 日发布改定；不是一行指针 | 计划的去重动作尚未完成；两边已出现规则漂移 |

app `c8dfc9c` 的提交正文确认历史验收使用 mac debug GUI、M152 build 0 dev，并核对 Chromium `152.0.7977.140`。这能证明发生过真实验收与缺陷修复，不能独自证明上表所有判据通过。N-1 的既有设计允许使用同 edition dev 构建并注明；目前没有足够记录证明已实施此方案。

## 4. 发布状态与有效条件

| 状态 | 2026-11-10 证据结论 |
| --- | --- |
| 包版本与公开发布配置 | `package.json` 为 `0.1.0`，含 `publishConfig.access=public`、`provenance=true`；CHANGELOG 有 2026-10-31 首版条目 |
| npm 已发布 | 本轮未查询 npm registry；本地元数据和安装示例不能证明已发布 |
| GitHub 仓库已公开 | 本轮未核验远端 visibility；历史计划与联合发布决定描述发布前私有，不能据此断言当前远端状态 |
| 示例已公开 | app 示例已落地，`package.json` 为 `private: true`；这是 npm 配置，不是 GitHub 可见性证据。示例公开状态未作远端核验 |
| M2“随时可发” | 应有验收、pack 验证与 tag；上述证据缺口未收齐，不能宣布完成 |

有效联合条件为 0.1.0 发布同日完成：应用可下载、npm 发包、包仓转公开、示例公开、官网去 noindex、G0 起算；双平台须满足 app `PLAN.md` 中 mac 与 Windows 的前置。M2 阶段只做可发布准备。既有“先发布 M2 再进入后续阶段”和“立即创建独立公开示例仓”表述已被更新的决定覆盖。

## 5. Env Spec 定义权与副本证据

app M2 设计 §3.1 明文规定：schema 当时唯一来源为 app 的 `docs/cross-repo/env-spec.schema.json`，**M2 包仓转公开后迁到包仓并以包仓为准**，app 保留副本及一致性守卫。该条件没有被“本仓含有 schema”或 `exports` 配置自动满足。公开状态未核实前，迁移入口应写明既有定义方和迁移条件；正式交接需要记录触发证据、版本和副本同步责任。

[SOURCE.md](../../test/vectors/SOURCE.md) 记录于 2026-10-30 从 app `394b544` 逐字节复制 schema/向量，37 条向量增为 41 条（补整数值浮点数规则）；本仓同步提交为 `affd1cb`。本次同时比较本仓文件、app 工作副本、app `394b544` 与 app `d6c8a5c` 的 Git 内容，全部逐字节相同，解析后 JSON 也相同。

| 内容 | 本仓分发/测试副本 | app 对应仓内路径 | 本次差异 |
| --- | --- | --- | --- |
| Env Spec v1 schema | `schema/env-spec.schema.json` | `docs/cross-repo/env-spec.schema.json` | 无 |
| 共享向量 | `test/vectors/env-spec-vectors.json` | `src-tauri/tests/fixtures/env-spec-vectors.json` | 无；均为 41 条，5 条有效、36 条拒绝 |
| 共享措辞表 | `scripts/banned-words.txt` | `src-tauri/tests/fixtures/banned-words.txt` | 无；15 条，本包额外规则在脚本内 |

逐文件 SHA-256（每行均为两仓对应内容的共同哈希）：

```text
schema  32f48c9af3d8fd7f4b4c643ded573683c6162c74abae093019a981e8771dbc34
vectors f02009de68e1129a9eecaceef96abf58fe483efe7a87c4d09307689ee6e5a336
words   6815d7ade196d7497f39f0c5e867db537f2d8c31265adcb8e429d7fdd2cd7a57
```

守卫边界：本包 `test/unit/env-spec.test.ts` 校验本地 41 向量的结果、error kind/key，并检查 schema 顶层及嵌套键与 TS 校验器键集合相同；app `src-tauri/tests/guard_envspec.rs` 检查其本地向量、Rust 校验器、schema 键集合与序列化。两者并未自动读取另一个仓的最新文件，也没有证明所有 JSON Schema 约束均与两套校验器等价。本次跨仓哈希相等是人工核对结果，不是持续的跨仓 CI 保证；app Rust 守卫本次未运行。

app `docs/open-items.md` M2F-E①仍称 TS 名称长度按 UTF-16 计。当前本包已用 `[...s].length`，有 64/65 个补充平面字符测试；`colorScheme` 非法值也已归 `type`。这两项不能继续当成本包未实现的修复单；需要 app 在原台账复核更新，不在本轮跨仓修改。

## 6. 跨仓输入输出与不可丢失的规则

- 本地 API：路径版本 `/api/v1` 与握手数字 `apiVersion=2` 是不同概念。app 实现仍回 2；包拒绝低于 2 的版本。`keychain_timeout` 是 2026-10-31 v1 内增量错误，不是一次 `apiVersion` 升级。
- 输入：包消费 status、profiles、kernels、start/stop、baseline、license；输出：POST runs、PATCH run、POST signals、PUT baseline。Env Spec 文件由包直接读取，reporter 把路径和快照随 run 交给 app；包不调用 env-specs 管理接口。
- 错误：按 `code` 及 `ticket_unavailable.reason` 分支，不解析文案。连接拒绝或本地 Bearer 401 时重读发现文件重试一次；其余错误不按 HTTP 状态盲目重试。未知应用 code 原样透传并提供通用 hint。
- 超时与 fallback：普通 REST 50 秒，start 75 秒；app 密钥读取 60 秒后可报 `keychain_timeout`。首次 start 的该错误可警告后重试一次，受 worker 240 秒预算与收尾余量约束；不能把它当应用不存在。fallback 只容许 `app_not_running`、`kernel_missing`、`unsupported_platform`，票、Profile、鉴权、版本与超时错误均不静默 fallback。
- fixtures：按 `parallelIndex` 分配 Profile；持久默认 context；`browser` fixture 不开放；每测试新 page 并回收测试产生的页面，初始页保留。基线在 worker 启动时取一次，只在内存中使用。
- reporter：50 条或 2 秒冲刷，收尾最多 5 秒；登记失败只警告，不改变测试退出码。错误消息按 UTF-8 边界截至 4096 字节，附件只提交路径。
- 安全边界：包不处理信封、许可票、`os_crypt_key`、代理凭据或账号会话令牌；本地 API token 仅用于内存中的本地鉴权，不打印、不写日志/trace/附件。包自身不新增遥测或产品服务外联。
- 文案：产品名为 `Agilelynx`，内核称“浏览器内核 M<major>”；用户提示沿用 README 术语表及当前 app 页面名。`scripts/check-banned-words.mjs` 的措辞扫描覆盖 src、README、CHANGELOG、schema；品牌扫描覆盖 docs 和 README，无豁免。本仓文档不得写本机路径或参考产品名称/路径。当前脚本并没有自动保证所有文档都不含本机路径，仍须审阅。

server、内核、官网的变化通过 app 契约和联合发布安排输入本包，不应把它们的实现细节或凭据处理搬进 AGENTS。

## 7. 过期内容与迁移风险

1. 本仓设计仍标草案、旧计划称空仓，并保留大量未勾步骤；这些是历史写作状态，不能覆盖已有实现。应保留可追溯的设计/提交依据，正式迁移时提炼短规则。
2. 本仓 Task 10 / 设计仍写 M2 对外发布和独立示例仓；app 同名文件及决策已有 11 月 1 日改定。app 又未完成“一行指针”去重，导致两份长文分别更新。正式迁移需先对齐有效决定再收敛来源；本轮不删除或改写这些文件。
3. trace 优先级冲突：旧设计 §2.2 / 计划 Task 5 说包 trace 优先；当前 README、`src/index.ts`、`f6b7a13` 修复按原生 `use.trace` 优先，并发出包 trace 不生效警告。不能把旧设计一句复制进新入口后据此回退实现。历史摘要把该文档收尾留给 owner；应明确采用现行为还是另立行为变更。
4. “当前 schema/向量一致”与“定义权已迁移”必须分开。后续 schema 修改应同步来源版本和向量证据；不要默认靠两仓现有本地守卫就能发现跨仓漂移。
5. Task 10 历史部分通过、新示例待验、GUI 待重做、N-1 缺回执并存。迁移不得把它们合并成一个“已完成”，也不能仅依据空表删除既有历史结论。
6. app 的部分 G0 历史段仍保留“达标后进 M3”的旧顺序；本轮已确认 M3/M4 → 0.1.0 → G0。入口引用当前决定并指出原台账待收敛，不能重复引入旧顺序。

## 8. 建议的迁移文件与下一步

仅在后续正式入口迁移任务中新增根 `AGENTS.md`，建议按以下顺序组织：职责与非职责；真相源及冲突处理；最短开发/验证命令；Env Spec 与本地 API 契约；fixtures/reporter/安全和文案规则；跨仓协作与发布边界。阶段状态只留原台账指针，历史 Task 清单、性能表、完整错误表和本快照不全文搬入。

现有本仓设计、计划、README、SOURCE、spike 继续作为引用材料。后续应单独收敛 trace 与发布条款、app 全文副本去重、Task 10 验收回执，保留可定位的提交和日期。当前没有需要迁移/删除的本仓 Claude 配置或 memory 文件；无需为迁移而创建一个旧入口。是否另设局部规则文件应由真实复杂度决定，本次不预建目录。

需要 owner brainstorm 的实质选择：

- 示例在 0.1.0 发布时原地公开还是抽出独立仓，仍是既有未决项。
- trace 契约收尾是否正式采用现有“原生优先”行为；若改变行为，应另派实现与验收任务，不能借入口迁移顺带修改。

Env Spec 的公开后迁移条件、联合发布日、M3/M4 与 G0 顺序已确定，本轮不要求重决；仅当 owner 要提前公开或改定义权时才需变更决定。补齐 GUI/N-1/新示例回执、复核远端发布状态、验证 pack/tag、确定副本同步操作是执行与证据补全工作，不伪装成新的产品决策。仍在 app 的原待办与示例验收表收口。

## 9. 本次验证结果与未执行项

使用已有依赖，Node `v22.16.0`、npm `10.9.2`；没有下载依赖或浏览器，没有启动真 app、读取发现文件或申请钥匙串。

| 命令或检查 | 结果 |
| --- | --- |
| `./node_modules/.bin/tsc -p tsconfig.json --noEmit` | PASS，退出 0，无生成产物 |
| `./node_modules/.bin/tsc -p test/types --noEmit` | PASS，退出 0 |
| `./node_modules/.bin/vitest run --exclude test/unit/cli.test.ts` | PASS，10 文件、143 测试；涵盖 Env Spec、客户端假 API、reporter、超时、导出与守卫等 |
| schema / vectors / words SHA-256 与字节比较 | PASS，见第 5 节；schema/向量还比对了 app 历史来源提交 |
| `git tag --list` | 本地无 tag；未查询远端 |
| `npm run lint:words` | PASS，退出 0；措辞扫描 15 文件、既有豁免 1 行；品牌扫描 5 文件（含本报告） |
| 报告本地链接与路径检查 | 25 个链接目标均存在；无本机绝对路径或外部编排目录引用 |

本次不运行完整 `npm test`（其中 CLI 测试启动 Chromium）、`npm run test:e2e`、app Rust/GUI/真内核测试、真实 baseline save/doctor、N-1 或断网现场验收；也不执行 build/prepack/npm pack、npm registry 查询、GitHub visibility/CI 查询、tag、提交、推送与发布。类型检查不等于构建产物或 tarball 验证，143 项通过也不等于全量 CI 或 Task 10 完成。

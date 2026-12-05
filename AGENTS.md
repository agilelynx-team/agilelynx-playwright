# agilelynx-playwright

本文件是本仓唯一活跃指令入口；根目录 `CLAUDE.md` 仅为单行 `@AGENTS.md` 兼容指针，不建立第二份规则副本。保持 ≤200 行，以稳定规则和来源指针为主。

## 职责与工程

- 交付 `@agilelynx/playwright`：fixtures、reporter、`agilelynx` CLI、Env Spec TS 校验及 JSON Schema 分发。
- 包经 app 本地 REST 启动 Profile，通过 CDP 使用其持久默认 context；内核管理、Profile 存储、许可、基线存储与运行记录属于 app。
- TypeScript、ESM、`tsc` 构建、零运行时依赖。Node `>=20.19`，`@playwright/test` peer `>=1.64.0 <2`；精确版本与导出面见 [package.json](package.json)。
- `src/env-spec.ts` / `discovery.ts` / `client.ts` / `scoped-client.ts` / `profile-access.ts` / `strict-json.ts` / `errors.ts`：契约、发现与客户端；`session.ts` / `layers.ts` / `storage.ts` / `fallback.ts` / `checkpoint-run.ts` / `run-binding.ts`：会话与运行保护；`failure-capture.ts` / `failure-attempt.ts` / `live-capture.ts` / `file-source-*.ts` / `raw-trace-*.ts`：失败采集与来源登记；`index.ts` / `reporter.ts` / `cli.ts`：入口。

## 从哪里恢复上下文

- [README](README.md)：当前用法、术语、选项、错误和开发命令。
- Task 10 当前步骤见[计划](docs/plans/2026-10-30-m2-playwright-package.md#task-10-文档消费者示例对真应用验收与发布准备)，结果见[候选检查与缺口](docs/cross-repo/2026-11-17-m2-readiness.md)。Task 1–9 主要实现已落地，旧未勾选框不授权重做。
- 定价 B 包消费的 P1/P2 候选、验证与剩余门禁见[执行记录](docs/cross-repo/2026-11-19-pricing-b-implementation.md)，不据草案提前添加接口。
- 团队工作区 P1/P2/J1 的包侧设计、计划及生产方接收证据见[团队工作区回执](docs/cross-repo/2026-11-28-team-workspaces-implementation.md)。
- M3 失败采集与文件来源登记：[设计](docs/specs/2026-12-02-m3-failure-attempt-design.md)、[计划](docs/plans/2026-12-02-m3-failure-attempt.md)。
- A5 个人运行存档保护：[设计](docs/specs/2026-12-04-a5-run-checkpoints-design.md)、[计划](docs/plans/2026-12-04-a5-run-checkpoints.md)。
- T27 原生 Trace 独立来源登记：[设计](docs/specs/2026-12-05-raw-trace-registration-design.md)、[计划](docs/plans/2026-12-05-raw-trace-registration.md)。
- [包设计](docs/specs/2026-10-30-m2-playwright-package-design.md)是维护来源，相关章节按需读取；历史实施步骤、[迁移结果](docs/cross-repo/codex-migration-result.md)及[预检快照](docs/cross-repo/codex-migration-preflight.md)仅供追溯，不默认通读，不用旧冲突覆盖后继决定。
- [freshStorage spike](docs/spikes/fresh-storage.md)：恢复方式、清理范围与历史预算依据。
- app 产品决定：`agilelynx-app` 的 `PLAN.md`、`docs/decisions.md`；业务待办在其 `docs/open-items.md`，消费者示例验收在 `examples/playwright-basic/README.md`。跨仓指针用仓名和仓内路径，不写本机路径。
- 规则冲突先核对已确认的后继决定与实际证据，不用过期计划回退现有行为；影响产品或契约的新分歧交 owner 决定。

## 文档维护（2026-11-17 生效）

- 活跃文档只记决策结论、批准/待审状态、生效日、必要理由或翻转条件、契约边界、未完成项及验证结果/证据指针。
- 结果更新到原段落；删除或合并对话复述、确认轮次、消息流水、逐轮修订和重复回执，不新增清理过程日志或聊天副本。
- 一个事实维护一处，其余链接；历史 spec、迁移、归档按需查阅。版本/产物摘要对应、有效源码证据、故障原因、测试命令/结果和未齐验收不能作为聊天删除。

## 契约与来源

- 应用本地 REST 来源为 `agilelynx-app` 的 `docs/cross-repo/local-api-shape.md` v1，以 app 实现为准。路径 `/api/v1` 与握手 `apiVersion` 分开；包要求 `apiVersion >=2`。
- Env Spec v1 的定义权条件在 app `docs/superpowers/specs/2026-10-30-m2-app-design.md` §3.1：包仓转公开后才迁到包仓，app 保留副本与守卫。包当前分发 schema 不证明定义权已经迁移。
- [v1 schema](schema/env-spec.schema.json)、[v2 schema](schema/env-spec-v2.schema.json) 及共享向量集（Env Spec v1/v2、Profile access、API3、A5、M3、T27）按 [SOURCE.md](test/vectors/SOURCE.md) 记录来源。更新应同步版本、向量和两仓证据；两仓各跑本地守卫不等于自动检查跨仓副本一致。
- 包直接读 Env Spec，reporter 随 run 提交路径和快照；不承担 app 的 Env Spec 管理接口。
- 错误按 `code` 与 `ticket_unavailable.reason` 分支，不解析 message，不用 HTTP 状态推断票错误。本地 401 是 Bearer 鉴权失败；连接拒绝或鉴权失败按现有客户端规则重读发现文件重试一次。
- `keychain_timeout` 是 v1 内增量错误，最低 `apiVersion` 仍为 2。保持 start 重试、超时和清理余量的边界，具体值读代码与对应测试。

## fixtures、reporter 与 CLI

- Profile 按 `parallelIndex` 分配，不能改为 `workerIndex`；workers 不得超过 profiles 个数。
- 持久默认 context 不在每个测试新建/关闭；每测试新 page 并清理测试产生的页面，保留初始页。`browser` fixture 不可用。
- 基线在 worker 启动时取一次，只留内存。`freshStorage` 的清理及恢复范围按 README 与 spike，不扩大为未验证的隔离承诺。
- 原生 `use.trace` 的 mode 非 `'off'` 时优先，`agilelynx.trace` 让位并警告一次；原生未设置或为 `'off'` 时由包选项控制。owner 2026-11-10 确认，只修正文档，见设计 §2.2 / §10。
- fallback 仅限 `app_not_running`、`kernel_missing`、`unsupported_platform`，且用户选择 `fallback: 'playwright'`。票、Profile、鉴权、版本和超时错误不得静默 fallback。
- reporter 每 50 条或 2 秒冲刷，收尾总等待 ≤5 秒；登记失败只警告，绝不改变测试退出码。错误消息按 UTF-8 字符边界截到 4096 字节，附件只传路径。
- CLI 的 `baseline save` / `doctor` 参数、路径基准与退出码见 README；doctor 不启动内核。登录态输出只显示数量，不打印 cookie 内容。

## 安全与文案

- 包不处理信封、票、`os_crypt_key`、代理凭据或账号会话令牌。本地 API token 只在内存用于本地鉴权，不打印、不写日志、trace、附件或错误信息。
- 包只访问本地 `127.0.0.1` API 与被测站点，不新增遥测或产品服务外联。
- 产品名写 `Agilelynx`；内核称“浏览器内核 M<major>”；用户提示遵循 README 术语表和当前 app 页面名称。
- 禁用措辞来源是 [共享表](scripts/banned-words.txt)及 [守卫](scripts/check-banned-words.mjs)。文案与错误不加入禁用字段的解释性宣传；不承诺“任何浏览器版本”。
- 措辞守卫扫 src、README、CHANGELOG、schema、AGENTS.md、CLAUDE.md；品牌守卫扫 docs、README、AGENTS.md、CLAUDE.md，无豁免。
- 仓内文档不含本机路径、外部编排目录、参考产品名称或路径；不引入参考产品依赖。只迁入有效契约，不复制外部实现。

## 验证与变更纪律

```sh
npm run build
npm test
npm run test:e2e
npm run lint:words
```

- CI 见 [.github/workflows/ci.yml](.github/workflows/ci.yml)：Ubuntu/macOS/Windows，先安装 Chromium，再跑单测和集成。
- 纯文档修改运行 `npm run lint:words`，检查链接、来源、入口行数与冲突措辞；不为文档变更重复全套浏览器测试或现场验收。
- 代码/打包修改按影响运行 build、单测、集成与导出检查。部分单测也启动 Chromium，不将整个 `npm test` 误称为纯离线静态检查。
- 真应用、GUI、N-1 与断网验收不由假 API 测试代替；回执写环境、版本、结果及未验证范围。
- 保留已有未提交改动；各仓会话只写各自仓。跨仓契约变化先明确责任方和接收证据，不顺带改其他仓。

## 发布边界

- M2 只做到“随时可发”：验收通过、pack 验证与 tag 证据。版本元数据、打包、tag、npm 已发、仓库公开、示例公开是不同状态。
- 0.1.0 同日完成应用可下载、npm 发包、包仓转公开、示例公开、官网去 noindex、G0 起算；mac 与 Windows 同发，前置读 app `PLAN.md` §6。
- 顺序为 M3/M4 → 0.1.0 发布 → 60 天 G0；达标沿现方向迭代，未达标复盘调整，不将 G0 变成 M3 前置。
- 示例发布前放 app 私有 `examples/playwright-basic/`，发布时再定原地公开或独立仓。目录规则和验收归 app，不为入口迁移新建公开示例仓。
- Task 10、GUI、N-1 等证据缺口继续保留。提交、推送、tag、部署、发布及公开操作须有对应任务授权；入口迁移本身不授权这些动作。

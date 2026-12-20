# Changelog

## 0.1.0-preview.1 - 2026-12-20（未发布预览候选）

首个预览候选版本（供 `preview` dist-tag 验证；正式 `0.1.0` 发布与包仓转公开按协同发布条件推进）。

- `test` / `expect` 与 `@playwright/test` 的全部导出：`context` / `page` fixture 连到 Agilelynx 应用启动的 Profile（持久档案，按 `parallelIndex` 分配）。
- Env Spec v1：JSON 文件与 `env-spec.schema.json`；`agilelynx.envSpec` 与环境变量 `AGILELYNX_ENV`。
- 选项 `fallback`、`freshStorage`、`headless`、`trace`、`appDataDir`。
- `freshStorage`：每个测试前恢复基线。
- `@agilelynx/playwright/reporter`：向应用登记运行与每个用例的结果，不改变退出码。
- 命令行 `agilelynx baseline save`（`--no-wait`）与 `agilelynx doctor`，退出码 0 / 1 / 2。
- 统一的 `AgilelynxError`（`code`、`message`、`hint`）。
- 处理应用的 `keychain_timeout`（503，等待系统钥匙串授权超时）：`start` 请求超时 75 秒，打印警告并重试一次，再失败则报错并给出提示，从不 fallback。应用侧为 v1 内的增量变更，最低要求仍是 `apiVersion` 2。
- `/profile-access` 资格诊断与配额/权益错误码（`profile_locked`、`device_ineligible`、`entitlement_unavailable`、`entitlement_changed`），纳入 `agilelynx doctor` 与启动失败处理。
- Env Spec v2（`schema/env-spec-v2.schema.json`）与 API3 团队工作区作用域客户端（`scoped-client.ts` 及 `local_scope_changed` / `team_*` 错误码），团队配置下禁用 fallback。
- A5 个人运行存档保护（`checkpoint-run.ts`、`run-binding.ts`），支持运行期保护状态绑定与 `checkpoint_*` 错误透传。
- M3 失败采集与文件来源登记（`failure-capture.ts`、`failure-attempt.ts`、`live-capture.ts`、`file-source-*.ts`），记录失败尝试并登记最终附件来源。
- T27 原生 Trace 独立来源登记（`raw-trace-client.ts`、`raw-trace-proof.ts`），按 `raw-trace-source-v1` 在 API2/API3 独立登记原生 Trace 原件并保持原测试退出码。
- 要求应用 `apiVersion ≥ 2`，Node `>=20.19`，`@playwright/test` `>=1.64.0 <2`。

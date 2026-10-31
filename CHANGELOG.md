# Changelog

## 0.1.0 - 2026-10-31

首个版本。

- `test` / `expect` 与 `@playwright/test` 的全部导出：`context` / `page` fixture 连到 Agilelynx 应用启动的 Profile（持久身份，按 `parallelIndex` 分配）。
- Env Spec v1：JSON 文件与 `env-spec.schema.json`；`agilelynx.envSpec` 与环境变量 `AGILELYNX_ENV`。
- 选项 `fallback`、`freshStorage`、`headless`、`trace`、`appDataDir`。
- `freshStorage`：每个测试前恢复基线。
- `@agilelynx/playwright/reporter`：向应用登记运行与每个用例的结果，不改变退出码。
- 命令行 `agilelynx baseline save`（`--no-wait`）与 `agilelynx doctor`，退出码 0 / 1 / 2。
- 统一的 `AgilelynxError`（`code`、`message`、`hint`）。
- 处理应用的 `keychain_timeout`（503，等待系统钥匙串授权超时）：`start` 请求超时 75 秒，打印警告并重试一次，再失败则报错并给出提示，从不 fallback。应用侧为 v1 内的增量变更，最低要求仍是 `apiVersion` 2。
- 要求应用 `apiVersion ≥ 2`，Node `>=20.19`，`@playwright/test` `>=1.64.0 <2`。

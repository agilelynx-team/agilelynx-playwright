# agilelynx-playwright 派单：`@agilelynx/playwright` M2 包（2026-10-30）

> 来自编排会话。本文件复制进 `agilelynx-playwright` 仓 `docs/cross-repo/package-brief.md`，之后以仓内副本为准；仓内文档⛔ 引用任何本机路径。

## 1 任务

按 app 仓 **owner 已认可**的 spec 与 **编排已审**的 plan 实施包：
- spec：`agilelynx-app/docs/superpowers/specs/2026-10-30-m2-playwright-package-design.md`
- plan：`agilelynx-app/docs/superpowers/plans/2026-10-30-m2-playwright-package.md`（10 task）
- 两者以 app 仓 origin/main `03b69ea` 为准读取。plan Task 1 把 spec 与 plan 复制进本仓 `docs/`（文首注明「本仓为准；来源 agilelynx-app 同名文件」），之后以本仓副本为真相源；app 仓原件改指针由 app 会话在 Task 10 时做，经编排协调。

## 2 契约输入（真相源在 app 仓，只引用、不复制改写；向量与 schema 原样复制并记来源 commit）

| 内容 | 位置（app 仓 `03b69ea`） | 要点 |
|---|---|---|
| 本地 REST v1 | `docs/cross-repo/local-api-shape.md` | `apiVersion` = **2**，包须检查 `>= 2`；错误按 `code` 分支（v0 → v1 改过状态码，不按状态码推断）；错误体可选 `retryAfter` / `deviceLimit` / `devicesBound` |
| Env Spec 文件 v1 | `docs/cross-repo/env-spec.schema.json` + `src-tauri/tests/fixtures/env-spec-vectors.json`（37 条） | 规则在 schema `$comment`（含 kind 规则、嵌套未知键拒绝、kernelMajor 类型 / 范围）；包 Task 2 跑同一份向量；名称长度按 Unicode 标量计 |
| 运行与信号 | 同 local-api-shape.md | 信号除 `seq` 外全部可空（Playwright 崩溃路径 `parallelIndex = -1`、`duration = -1` 均接受）；每批 ≤ 500 条、≤ 2 MiB；重复 seq 覆盖；未知 run → 404 `run_not_found` |
| 基线 | 同上 | PUT ≤ 10 MiB；钥匙串条目被删 → 409 `key_missing`；密钥已变 → 502 `profile_key_lost`；尚无基线 → 404 `baseline_missing` |
| 禁用措辞表 | `src-tauri/tests/fixtures/banned-words.txt`（`0ac02b9`，15 条） | 逐字节照抄到本仓 + CI 守卫；口径：「端到端」只禁加密用语，end-to-end testing 放行（owner 2026-10-30） |

## 3 跨仓约束

- 独立性（PLAN T1）：⛔ 依赖 / 引用 agilelogin 任何仓、包、服务、域名。
- 包⛔ 处理信封、票、`os_crypt_key`、代理凭据、会话令牌；本地 API 令牌只在内存。
- 品牌 `Agilelynx`；内核只称「浏览器内核 M<major>」。
- 真应用验收（Task 10）：app origin/main ≥ `03b69ea`，内核 agilelynx dev 快照 TREE `bafeff7f`（在 app 会话手里，向其索取启动方式）。Q-G（两个大版本的判据 1 验收时点）owner 未定：Task 10 Step 1 的「dev 构建充 N-1」写法保留为备选，执行前问编排。
- 转公开、`npm publish`、建示例仓 `agilelynx-playwright-example`（Q-F，owner 建于 org）均为对外不可逆动作，执行前向 owner 确认。

## 4 流程与回报

执行方式由 owner 在本会话选（前例：app 用 subagent-driven，web 用 inline）。开工、每 task 合入、Task 10 验收结果与发布前各报编排一句（发消息前 `ListAgents` 查编排会话名，形如 `agilelynx-workspace-*`）。需要 app 仓改动（指针、向量 / schema 更新）一律经编排转 app 会话，不直接改 app 仓。

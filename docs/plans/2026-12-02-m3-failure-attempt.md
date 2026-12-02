# M3 失败尝试采集实施计划

> **实施方式**：按阶段交付。使用 executing-plans，先验证合成边界与原收尾，再接 App 固定契约。

**目标**：在页面或上下文清理之前采集失败尝试，交付可校验的页面归属和不完整结果。

**设计**：[包侧设计](../specs/2026-12-02-m3-failure-attempt-design.md)。TypeScript ESM，零运行时依赖，沿用仓内 Node 和 Playwright 版本。对外字段、暂存、重放权限由 App 维护。

## 1 · 不依赖 wire 的合成原型

- [x] 在 `test/unit/failure-attempt.test.ts` 固定同源双页不合并、不同 scheme/host/port 拒绝、导航后再核对、测试重试和 worker 独立、超限、只在失败后读、采集异常与晚到结果负控。
- [x] 写 `src/failure-attempt.ts` 的内部单次采集器。只消费已经归属当前尝试的页面和测试授权，数据在内存。原型由合成测试显式实例化。
- [x] 在隔离 Chromium 运行合成页面，验证失败页在关闭前可读，关闭后及上下文错误有缺项。核对 page/context 与 reporter 的时序对照。保留 trace、signals 和退出码测试作为回归。

macOS arm64、Node `22.16.0`、Playwright `1.64.1`。`npm test` 264 项通过，`npm run test:e2e` 51 项通过，构建和措辞检查通过。定向入口为 `npx playwright test test/e2e/failure-attempt.spec.ts`。实验使用测试 Chromium CDP 和合成 App API。两个 worker 槽位的四条尝试信号逐条核对了状态、重试和 Profile。子测试保留原失败与退出 1，成功重试跳过采集。普通报告、stderr/stdout、持久化 signals 和 Playwright 错误上下文均未出现合成存储内容、采集异常正文或本地测试 API token。

## 2 · 固定 wire 的本地消费

- [x] 从 `agilelynx-app` `6b534931c9bf9365f7854f02f75eee0b8701b200` 消费 `docs/cross-repo/m3-failure-capture/` 的个人采集 wire v1。固定归档静态检查 10 项通过，含 76 条 HTTP 向量、14 条客户端流程及 Usage、Receipt、signal 替换负控。
- [x] 经唯一合格的个人 run、Capability、授权、私有 WorkerGrant 和实际 start 的 Usage 后才允许 Stage。已接 API2 运行级失效标记和 API3 原 context 核对。Stage 与 Bind 各自用一次绝对截止，包括读响应体和允许的恢复。
- [x] 普通信号落库后，由独立队列 Bind 同一次尝试的引用。保留原生 trace 优先、50 条或 2 秒的信号冲刷，以及 reporter 收尾 ≤5 秒。定向入口为 `npx vitest run test/unit/m3-capture.test.ts` 和 `npx playwright test test/e2e/failure-attempt.spec.ts`。

| App 来源文件 | SHA-256 |
| --- | --- |
| `docs/cross-repo/m3-failure-capture/README.md` | `c6ac009b08c57589f276868eea3f2f5ac4d33f8f16d372b3888105e3e2bcba1a` |
| `docs/cross-repo/m3-failure-capture/schema.json` | `89e71498f382094894615ea22634a63b13d48b8ab7fbc041fb12bfe0ce7b68a2` |
| `docs/cross-repo/m3-failure-capture/vectors.json` | `8c89bca965d53f8dbe034f2f6d9679afb475d88c35fda91b2b88df980471a885` |
| `scripts/test_m3_failure_capture_contract.py` | `dedc85eea9f7f43100dbffdbdf170eb4800f3cfc7832183bfde09dc1ae24c212` |

API2 集成使用回环假 App、两个测试 Chromium 与合成页面状态。四次启动交出四份 Usage，三个失败尝试逐条绑定各自已落库的 signal；成功重试保留原行为。API3 定向测试使用回环 HTTP，覆盖原 context、同一启动键、401 恢复截止和切号拒绝。独立复核的三项兼容性负控覆盖 API3 启动超时后的原 attempt 查询、重名项目的普通报告关联，以及 API2 扩展启动 401 保留原码且仅发送一次。固定归档中替换成功 Stage 的 `usageId` 为未签发 UUID 已触发流程断言。

本阶段构建、278 项单测、52 项集成、措辞及包导出检查均通过。真实页面采集仍由生产方启用后的阶段接线。

## 3 · 真实 App 联验

- [ ] 固定 App 真实 Capability、运行业务路由和加密暂存后，在 `src/index.ts` 两个 teardown 前接同一尝试。证明剩余清理预算、尝试与文档归属后才读取受权的页面状态。Cookie 原始范围不可证时记录缺项。pageId 的 trace 绑定及带身份打开现场由 M3.4 另行验证。
- [ ] 用固定独立 tarball、真实私有 App 和品牌开发内核验失败及成功重试。完整权限、销毁、真实导出和重放验收由生产方与 J1/Task 10 分别记录。

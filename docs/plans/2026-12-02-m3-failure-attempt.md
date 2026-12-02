# M3 失败尝试采集实施计划

> **实施方式**：按阶段交付。使用 executing-plans，先验证合成边界与原收尾，再接 App 固定契约。

**目标**：在页面或上下文清理之前采集失败尝试，交付可校验的页面归属和不完整结果。

**设计**：[包侧设计](../specs/2026-12-02-m3-failure-attempt-design.md)。TypeScript ESM，零运行时依赖，沿用仓内 Node 和 Playwright 版本。对外字段、暂存、重放权限由 App 维护。

## 1 · 不依赖 wire 的合成原型

- [x] 在 `test/unit/failure-attempt.test.ts` 固定同源双页不合并、不同 scheme/host/port 拒绝、导航后再核对、测试重试和 worker 独立、超限、只在失败后读、采集异常与晚到结果负控。
- [x] 写 `src/failure-attempt.ts` 的内部单次采集器。只消费已经归属当前尝试的页面和测试授权，数据在内存。原型由合成测试显式实例化。
- [x] 在隔离 Chromium 运行合成页面，验证失败页在关闭前可读，关闭后及上下文错误有缺项。核对 page/context 与 reporter 的时序对照。保留 trace、signals 和退出码测试作为回归。

macOS arm64、Node `22.16.0`、Playwright `1.64.1`。`npm test` 264 项通过，`npm run test:e2e` 51 项通过，构建和措辞检查通过。定向入口为 `npx playwright test test/e2e/failure-attempt.spec.ts`。实验使用测试 Chromium CDP 和合成 App API。两个 worker 槽位的四条尝试信号逐条核对了状态、重试和 Profile。子测试保留原失败与退出 1，成功重试跳过采集。普通报告、stderr/stdout、持久化 signals 和 Playwright 错误上下文均未出现合成存储内容、采集异常正文或本地测试 API token。

## 2 · App 固定后接线

- [ ] 校验 App 授权、启动绑定、DTO、拒绝向量和版本摘要。核对 API2 兼容和 API3 个人范围。未固定前仅合成原型。
- [ ] 在 `src/index.ts` 两个 teardown 前接同一尝试，在 `src/session.ts` 保留实际启动绑定。只有 App 明确批准的路径才读取 Cookie/localStorage。接 app 的加密暂存，普通附件和日志只保留原行为。
- [ ] 在 `src/reporter.ts` 绑定经核的引用，保留原生 trace 优先和 ≤5 秒收尾。回归拒绝旧 owner、晚到提交、页面归属冲突、多 worker、fallback 和缺失 reporter。
- [ ] 用固定独立 tarball、真实私有 App 和品牌开发内核验失败及成功重试。完整权限、销毁、真实导出和重放验收由生产方与 J1/Task 10 分别记录。

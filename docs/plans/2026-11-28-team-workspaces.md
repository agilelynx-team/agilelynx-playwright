# 团队工作区 · Playwright P1/P2/J1 实施计划

日期 2026-11-28。执行依据为[包侧设计](../specs/2026-11-28-team-workspaces-design.md)和[接收与执行回执](../cross-repo/2026-11-28-team-workspaces-implementation.md)。在现有仓会话执行，生产方冻结后接线。

## P1a · 现役 API2 回归和测试准备

- [x] 在 `test/unit/team-workspaces.test.ts` 用真实回环 HTTP 锁定两个边界。主体切换时，旧客户端对数据入口的本地 Bearer 恢复遇到业务拒绝即结束；已接收的 start 迟到返回拒绝时，worker 保留原错误及请求目的地。
- [x] 复用 `test/fake-app.ts` 的认证、路由记录和可替换响应。增加一次性控制响应的能力，以请求到达为时序屏障，供后续 A0 向量驱动的重绑、迟到响应、claim 测试复用。
- [x] 在 `test/e2e/reporter.spec.ts` 验证 API2 reporter 在信号上报中遇主体切换后的拒绝，保留测试结果与退出码。
- [x] 运行 API2 定向、完整单测、构建、集成、措辞守卫和差异检查。结果见[回执](../cross-repo/2026-11-28-team-workspaces-implementation.md#首批本地验证)。

## P1b · 接收 A0，消费 A2 的 API3

- [x] 复核 app API3.3 候选的路由、DTO、错误与生命周期、能力、v1/v2 schema、兼容向量及 SHA。读取结果和待澄清差异见[消费审阅](../cross-repo/2026-11-28-team-workspaces-implementation.md#api33-消费审阅)。
- [x] 将候选向量用于 API2 客户端的合成兼容测试，验证旧 stop 在换 Bearer 后服从业务锁定，v2 场景也不会在 API2 上查询档案或 fallback。
- [ ] 接收 app 冻结回执，复核差异关闭情况和最终 SHA。按生产方交付同步分发 schema、向量和 `test/vectors/SOURCE.md`。
- [ ] 为 `src/{client,discovery,session,env-spec,cli,index,errors}.ts` 先补红灯测试。检查 API2 遇 v2、缺团队能力、API3 v1 固定个人、同名不同 UUID、分页、`parallelIndex`、401 继续与拒绝重放、启动响应丢失、旧 claim 释放、团队任何 fallback 禁用，以及只读 doctor。团队意图须在可能触发连接 fallback 之前确定。
- [ ] 实现、跑定向与完整回归。更新 README 与 schema 导出，检查现有 v1 导出、类型和零运行时依赖。

## P2 · 消费 A5 报告与附件

- [ ] 用 app 冻结的 run/usage/signal/附件示例给 `src/{reporter,session,index,client}.ts` 写回归。覆盖同 project 多 worker、同 slot 重试、reporter 登记后 worker 启动前切号、缺失关联、晚到响应、重复信号、附件登记拒绝与收尾超时，保留个人 API2 路径。
- [ ] 实现并运行构建、单测、集成、措辞、导出检查。分别记录报告登记和测试退出码。与 app 互核多 worker 实际 usage 和附件快照证据。

## J1 · 协同 app 联调

- [ ] 固定 app/包提交和权威规范摘要。由 app 安排真实本地候选窗口，包验证 personal v1 两分支、团队 v2、账号切换、并发认领和报告附件链路。
- [ ] 回执记录本地提交、推送、部署、现场与未覆盖平台。各阶段保留已有发布授权边界。

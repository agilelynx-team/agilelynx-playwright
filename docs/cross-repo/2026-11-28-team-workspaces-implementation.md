# 2026-11-28 · 团队工作区 Playwright 消费回执

责任仓 `agilelynx-playwright`。实施基线 `feat/m2-package` / `5237d4b85e4bd2727e29138f935899bcb6555b01`。[包侧设计](../specs/2026-11-28-team-workspaces-design.md) · [P1/P2/J1 计划](../plans/2026-11-28-team-workspaces.md)。

## 来源与接收门槛

协调设计已进行一轮独立审查，原稿有 1 BLOCKER、7 HIGH、2 MEDIUM。TW-1 为审后派工版本，协议生产方冻结及真实浏览器证据按实施任务收口。

| 来源 | 本轮接收状态 |
| --- | --- |
| `agilelynx-app` · `docs/cross-repo/local-api-shape.md` | 接单时的 API2 文档修订 `2026-11-19-p2.1`，路径 v1 / API2，SHA-256 `cffb94d12cce56efd8b3be173cb1926006bca35eb50fcc3873089e682f2ee564`。随后见生产方 API3 路由候选 `2026-11-28-api3.1`。正式消费摘要待 A0 交齐后记录。 |
| `agilelynx-app` · `docs/cross-repo/env-spec.schema.json` | Env Spec v1，SHA-256 `32f48c9af3d8fd7f4b4c643ded573683c6162c74abae093019a981e8771dbc34`。向量来源见 [SOURCE.md](../../test/vectors/SOURCE.md)。v2 schema 和向量待 A0。 |

A0 交齐完整路由、读写 DTO、错误/生命周期语义、schema、向量和冻结摘要后开始 API3 消费。A2 提供能力与真实接口，A5 提供实际启动 usage 和附件关联，app 牵头 J1。

接收时专项核对三处包侧调用链。个人 v1 和团队 v2 如何分别进入显式作用域并拒绝跨主体重放，启动结果不确定或多人认领时如何查询与收尾，reporter 与 worker 如何通过同一作用域及实际启动关联交接 run、usage 和附件。团队同步可用性的证明由 app/server 提供。

## 首批本地验证

P1a 已完成。回环 HTTP 测试支持在实际请求到达后控制回复，可重现 Bearer 刷新和迟到响应。两个 worker 回归验证个人列表拒绝与迟到 start 拒绝均保留原错误，未扩大 fallback 或误发 stop。reporter 子进程回归验证已发出的信号遭遇迟到拒绝时保留原退出码。三项使用合成业务拒绝，证据覆盖 API2 客户端行为。

| 检查 | 结果 |
| --- | --- |
| `npm run build` | PASS |
| `npm test` | 15 文件，232/232 PASS，含公开入口类型检查和部分 Chromium 测试 |
| `npm run test:e2e` | 49/49 PASS，含真实 Playwright 子进程、测试 Chromium/CDP 和假本地 API |
| `npm run lint:words`、文档链接与 `git diff --check` | PASS |

环境为 macOS 27.2.1（26B131）arm64、Node 22.16.0、npm 10.9.2、Playwright 1.64.1。首批交付为文档和测试的本地提交。推送、部署与真实 app/团队工作区联合验收均未执行。P1b、P2 和 J1 仍待生产方交付。

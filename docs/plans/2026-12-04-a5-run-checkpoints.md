# A5 个人运行存档保护消费计划

> 按阶段使用 executing-plans。以 [包侧设计](../specs/2026-12-04-a5-run-checkpoints-design.md) 和固定 App 契约为准。

App `b07d9e9901677626f5438248224ba8fe3b4184a3`，生产方实现 `2c921235cda170417c340272dd51ac5f5221dea8`。

| App 源 | SHA-256 |
| --- | --- |
| `docs/cross-repo/profile-checkpoints.md` | `ae933e15980d65b1bb61f786fc48aed8bce3f1193abd8c2918f1019ecabe97d8` |
| `docs/cross-repo/profile-checkpoints.vectors.json` | `87f13b2d3cf7fa87066279b74da54fb04ae73be7c3594157e0d895d35ab391c7` |

- [x] 从 App 原始 blob 复制向量，测试能力与动作矩阵。实现 `src/checkpoint-run.ts` 的一次性选择、受理、ready 和拒绝。测试固定发现/context、绝对截止和重放 ID。
- [x] 在 reporter 注册实际项目及档案，在私有 bridge 上发布完整 ready 决定。在 worker 按实际槽与原 scope 复验后启动；用假 App 覆盖零启动、同组 ready、命名代、另发普通继续和原退出码。
- [ ] 用独立 tarball、真实隔离 App 和已登记 dev 内核验证 App 支持的成功链与零启动。核对固定二进制、发现入口、报告代际归因及清理；Windows、official 和生产独立验收。
- [x] 构建、单测、集成、包导出、措辞与阶段复核通过后交付假 App 阶段。固定 A5 宿主到位后先完成真实 A5，再接 [M3.3 真应用联验](2026-12-02-m3-failure-attempt.md#3--真实-app-联验)。

macOS arm64、Node `22.16.0` 和 Playwright `1.64.1` 验证 `npm run build`、`npm test` 292 项、`npm run test:e2e` 58 项、措辞和差异检查。独立复核后增加握手及正文共用截止、上下文证明期间发现变化零发送、已回受理响应后中断保留原 run ID、M3 失效时保留 A5 start 且移除 M3 权限的定向负控。

独立安装包 SHA-256 `1578190f6cf998e096d9a77a64ce75f1cf5a92bc9c0bc15792466e73a444267a`。从 `@agilelynx/playwright` 及 `@agilelynx/playwright/reporter` 入口对回环假 App 复跑 6 项，覆盖 API2 保护请求零启动、两槽同组 ready、准备拒绝、发现变化、显式新普通运行及缺 reporter。内部消费模块未新增公开导出。文件验证通过当前锁定的测试 Chromium。

固定 App 的 `GET /status` 仍公告 API2。App 的 A5b 真实测试在内部建立已登录的个人 MemoryStore、合成可信权益及命名代。包联验需要生产方固定的测试专用宿主，以真实握手提供个人 API3、A5 能力、隔离切点及可发现的原代。测试环境之外的原生桌面、品牌 dev 启动、实际报告代际、Windows 与 official 均按各自门禁验收。

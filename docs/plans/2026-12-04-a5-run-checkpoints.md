# A5 个人运行存档保护消费计划

> 按阶段使用 executing-plans。以 [包侧设计](../specs/2026-12-04-a5-run-checkpoints-design.md) 和固定 App 契约为准。

App `b07d9e9901677626f5438248224ba8fe3b4184a3`，生产方实现 `2c921235cda170417c340272dd51ac5f5221dea8`。

| App 源 | SHA-256 |
| --- | --- |
| `docs/cross-repo/profile-checkpoints.md` | `ae933e15980d65b1bb61f786fc48aed8bce3f1193abd8c2918f1019ecabe97d8` |
| `docs/cross-repo/profile-checkpoints.vectors.json` | `87f13b2d3cf7fa87066279b74da54fb04ae73be7c3594157e0d895d35ab391c7` |

- [x] 从 App 原始 blob 复制向量，测试能力与动作矩阵。实现 `src/checkpoint-run.ts` 的一次性选择、受理、ready 和拒绝。测试固定发现/context、绝对截止和重放 ID。
- [x] 在 reporter 注册实际项目及档案，在私有 bridge 上发布完整 ready 决定。在 worker 按实际槽与原 scope 复验后启动；用假 App 覆盖零启动、同组 ready、命名代、另发普通继续和原退出码。
- [x] 用独立 tarball、真实隔离 App 和已登记 dev 内核验证 macOS 成功链与零启动。核对固定二进制、发现入口、报告代际归因及清理。Windows、official 和生产独立验收。
- [x] 构建、单测、集成、包导出、措辞与阶段复核通过后交付假 App 阶段。固定 A5 宿主到位后先完成真实 A5，再接 [M3.3 真应用联验](2026-12-02-m3-failure-attempt.md#3--真实-app-联验)。

macOS arm64、Node `22.16.0` 和 Playwright `1.64.1` 验证 `npm run build`、`npm test` 292 项、`npm run test:e2e` 58 项、措辞和差异检查。独立复核后增加握手及正文共用截止、上下文证明期间发现变化零发送、已回受理响应后中断保留原 run ID、M3 失效时保留 A5 start 且移除 M3 权限的定向负控。

独立安装包 SHA-256 `1578190f6cf998e096d9a77a64ce75f1cf5a92bc9c0bc15792466e73a444267a`。从 `@agilelynx/playwright` 及 `@agilelynx/playwright/reporter` 入口对回环假 App 复跑 6 项，覆盖 API2 保护请求零启动、两槽同组 ready、准备拒绝、发现变化、显式新普通运行及缺 reporter。内部消费模块未新增公开导出。文件验证通过当前锁定的测试 Chromium。

## macOS 真实 App 消费

从 App `b55442269bab14e6af0cca06bcc96374d25ac1cc` 的 Git 归档构建 macOS arm64 debug `serve-checkpoint-fixture`，按 App `docs/cross-repo/profile-checkpoints.md` 的消费者隔离宿主说明启用 `test-util,dev-seed`。普通 App 仍公告 API2。隔离宿主通过现役发现公开个人 API3，使用 MemoryStore、回环合成账号和已登记开发签发，无团队能力、桌面授权头或 M3 授权夹具。

| 固定输入 | SHA-256 |
| --- | --- |
| App Git 归档 | `11f198143dad69d162dfcdbde49e82a349ebc7c7b7532bd7b19c6e84133d06c5` |
| App `docs/cross-repo/profile-checkpoints.md` | `6c80e8e2608cdee3c584f1a87a70a71adc0866df10ce3d6735e222f10d937665` |
| App `docs/cross-repo/profile-checkpoint-consumer-host.vectors.json` | `b89228106ece760e073cca3c5d43e687f06a1d0d6b95a846ec09d25f015c6a52` |
| `agilelynx-headless` | `3bb0dfcd4a4b6500d067e56584537eaf28a2c0c24c28b006c0e6498ee7fb61d7` |
| 开发内核 M152 `152.0.7977.140` build 0 | `20382e34dd1c3dd40235e803c0543c61360172b68d5eb117836e11e3424ed7d8` |
| 包 `fde82e8` 的独立 `0.1.0` tarball | `951d11e407a32ea3b9dd85d3bc20c8322b6c27913c25b7d5703f6d46eece9613` |
| macOS 进程见证器 | `1d7bd296443e1c7f58d1ad8a227001466c45ead6c382ea507c88038de4b6caf9` |

原运行向量摘要与本计划顶部一致。Node `20.19.0` / Playwright `1.64.0` 独立安装，核对 tarball 全部 46 个文件，含 40 个构建文件。将 [驱动](../../test/real-app/checkpoint-run/verify.mjs) 及同目录夹具放在独立安装目录，使用 [进程见证器](../../test/real-app/macos-process-witness.c)。

```sh
node checkpoint-run/verify.mjs --app-bin "$AGILELYNX_TEST_APP" \
  --kernel "$AGILELYNX_TEST_DEV_KERNEL" --witness "$AGILELYNX_TEST_WITNESS" \
  --node "$AGILELYNX_TEST_NODE" --playwright-cli "$AGILELYNX_TEST_PLAYWRIGHT_CLI"
```

- 三项拒绝各保留退出码 1。无可信切点为 409，缺命名为 404。桌面确认不可用在包内按实际能力拒绝，零受理。各项均零启动请求、零原生 spawn，工作目录 inode 不变。观察路由缺 Bearer 为 401，错 context 为 403。
- 三个命名恢复轮在 `preparing`、`ready` 与 worker 发出 start 前原生 spawn 计数不变。到达 `ready` 时工作目录 inode 已替换，启动沿用同一目录及原运行 ID。每轮仅一次启动，用 CDP PID 核对实际 App 子进程和固定内核路径。旧代清除本次合成标记，专门保存的另一个命名代恢复了该标记。
- 三轮 Playwright 退出依次为 0、1、0。scoped stop 使用原 instance/claim，作业成功且浏览器退出。独立 reporter 发出对应 signal 和终态，实测 `onEnd` 均低于 18 ms。替换原命名头后，两份旧报告仍返回原 generation 和 `retained`，查历史不增加 spawn。宿主退出 0，监听关闭，私有目录已移除。

净化日志 SHA-256 `cd8b5334b0b57c22ec2904cb7e5a26f91f3255bd0a80cae4486941a05e1d0fbd`。阶段范围为个人 dev API3 和 App 的实际历史报告数据。原生桌面授权与展示、系统凭据、Windows、official 和 M3 的 API3 授权链继续待验。

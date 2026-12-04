# A5 · 包侧个人运行存档保护

App 是运行保护协议与归档状态的定义方。依据 `agilelynx-app` `b07d9e9901677626f5438248224ba8fe3b4184a3` 的 `docs/cross-repo/profile-checkpoints.md`。A5 生产方实现为 `2c921235cda170417c340272dd51ac5f5221dea8`。

## 一次运行的选择

一次 Playwright 命令通过 `AGILELYNX_CHECKPOINT_RUN` 提供 JSON 选择。包的 fixtures 和 reporter 共享该选择。正常调用省略此变量。`kind: "protected"` 携明确的 `authorization: "fullProfile"`，或交由 `interaction: "desktop"` 引发本次 App 确认。可按 Profile 名指定 `starts`，数组每项包含 `profile` 和 App 协议的 `start`，默认从 `current` 开始。`kind: "ordinary"` 携 `confirmation: "continueWithoutProtection"` 与 `after: "protection" | "namedStart"`，可另行请求 App 桌面确认。每次调用产生新请求 ID。取消、关闭、拒绝或超时结束当前尝试。

## 登记、启动和收尾

- reporter 以当前选中的项目和全局 worker 槽位上限确定 Env Spec v1 中可被 `parallelIndex` 使用的编号，按本次 scoped 目录将名称解析成真实 Profile UUID。受保护运行只接受同一个个人 App 库，项目名须能唯一绑定，未参与的备用档案不进入本次申请。同一档案跨项目复用时只提交一项。请求中的项目 Profile 列表和本机授权清单来自同一组解析结果。
- 探测独立运行能力并固定个人 context 和回环发现。初次请求与重试使用同一选择和请求 ID；取得 run ID 后只轮询该 run。严格核对返回的决定、整个 Profile 集合、起点和不可变 generation。只有全部 ready 才原子发布 worker 绑定。绑定包含原 run、项目、Env Spec 摘要、发现身份以及有序 Profile UUID。缺 reporter、旧绑定、范围变化和等待超时都关闭该次启动。
- 受保护的 start 走原 scoped attempt 生命周期，带固定保护标记及精确 run/project/parallelIndex；保留原 claim 停止与报告。显式普通继续有独立请求和运行。仅在不要求桌面确认且独立能力不可用时可使用经确认的基础普通路径。普通路径不得补发保护标记。
- 已知受理的运行在中断或超时时按原作用域上报 `interrupted`，既有 reporter 终态负责成功、失败及复跑后总结果。包不计算配额、释放或替换代际，也不根据名字查最新代。App 通过原 run 保存实际 generation 和可用性。M3 和 trace 沿既有优先级，reporter 的 signals 和终态仍在原收尾上限内。

[消费计划](../plans/2026-12-04-a5-run-checkpoints.md)

# 团队工作区 · Playwright 包消费设计

日期 2026-11-28。按审后交接实施。产品定义归 `agilelynx-app` 的 `PLAN.md` 与 `docs/superpowers/specs/2026-11-28-team-workspaces-design.md`。本设计定义包侧职责及验证判据。

## 来源和边界

本地 API 的唯一规范是 `agilelynx-app` 的 `docs/cross-repo/local-api-shape.md`。Env Spec 的权威 schema 和向量由 app 提供，接收时更新 [SOURCE.md](../../test/vectors/SOURCE.md)。本仓 [回执](../cross-repo/2026-11-28-team-workspaces-implementation.md) 维护实际接收的版本、摘要和证据。A0 完整交付前，测试只使用现役契约和明确标为合成的拒绝样本。

包只通过现有回环发现及本地 Bearer 与 app 通信，继续保持零运行时依赖。app 管理工作区授权、Profile、基线、运行记录及本机数据。app/server 处理云会话、租约、同步、复制及私有附件传输。包持有的 API3 运行关联仅限 app 交付的本地标识。

## P1 · 场景、工作区和运行生命周期

- 保留 API2 路径供 Env Spec v1 使用。连接 API3 时，v1 也固定初始化时取得的账号上下文，按名称查显式个人工作区。v2 只在生产方声明支持团队能力时解析团队工作区、组和 UUID。契约升级、权限或上下文失败以结构化错误结束；团队禁用所有 fallback，个人保留既有行为。
- fixtures 维持 `parallelIndex` 对应 Env Spec 数组顺序，启动时核对内核大版本，通过 CDP 复用持久默认 context，按测试管理页面。CLI 和 fixtures 使用同一作用域解析；`doctor` 只读，个人设备启动资格保留其原语义。
- app 负责限制启动认领与异步停止。客户端在原作用域内关联 attempt、instance 和 claim，按权威接口消解丢失响应及释放自己的认领。401 重新发现连接只允许同一账号上下文继续。网络异常或迟到失败的处理必须保留旧操作的上下文，防止释放到新一代实例。

## P2 · 报告

- 登记后固定 run 归属，保留 Playwright project 名称。团队实际 Profile usage 随成功启动及 app 返回的认领关联，按每次执行及 worker 记录，支持同一 parallel slot 上的 worker 重试。缺失 usage 如实保留，来源 revision 取实际运行使用的版本。
- 团队附件由 reporter 向 app 登记本机路径和 app 认可的授权引用，按 run、signal 与附件标识关联。app 负责授权检查、接收时文件快照及异步传输。沿用错误文本 UTF-8 截断和本地登记失败警告。
- 保持 50 条或 2 秒冲刷，收尾总等待最多 5 秒。上报失败维持 Playwright 测试退出码。个人 API2 报告及附件形状保持兼容。

## J1 · 证据边界

包侧用测试 Chromium 和假本地 API 验证消费行为，真实 app、本地云候选与双平台证据由 app 牵头。验收固定源码提交、规范摘要和能力开关，并分别记录账户切换、同名跨组、重连与迟到 stop、多 worker usage、附件登记和退出码。历史 [Task 10](../cross-repo/2026-11-17-m2-readiness.md) 与[定价 B](../cross-repo/2026-11-19-pricing-b-implementation.md) 继续维护各自的验收状态。

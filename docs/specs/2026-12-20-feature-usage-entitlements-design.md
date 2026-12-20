# 功能与使用量收费 SDK 消费设计（Phase 2 待实施）

日期：2026-12-20。依据服务端 API v0.5 与跨仓产品定案（`agilelynx-app` `PLAN.md` T4 / T11）。本设计记录 Phase 2 待消费项，不修改现有 `src/` 或 `README.md` 错误表（待 App API2/API3 增量落地后同步）。

## 1. 新增错误码（全部永不 fallback）

当应用升级消费 `S2-signed-v2` 与团队配额后，以下错误码必须原样抛出 `AgilelynxError`，严禁静默退回 Playwright 自带 Chromium：

- `concurrency_limit_reached`（本地 409，附 `active` / `limit`）：本机自动化并发实例达到套餐上限（Free 1 / Personal 10）。
- `feature_requires_upgrade`（本地 403，附 `feature` / `required_tier`）：请求了当前档位未包含的能力（如 Free 请求运行前自动存档保护）。
- `team_lease_quota_exceeded`（云/本地 409，附 `active_leases` / `max_concurrent_leases`）：团队工作区并发活跃租约达到上限（`Team 25` 默认 5）。
- `team_storage_quota_exceeded`（云/本地 409，附 `used_bytes` / `reserved_bytes` / `limit_bytes`）：报告附件云空间已满（`Team 25` 默认 10 GiB；仅限 `run-attachment`，不阻塞 Profile 同步）。
- `team_subscription_required`（云/本地 402）：团队工作区未订阅、已进入 30 天只读宽限或审核锁定。

## 2. CLI `doctor` 诊断扩展（Phase 2）

- 个人模式展示：`Profiles: X/5 · Concurrent workers: Y/1 · Auto-checkpoint: off`（Personal 显示 `unlimited` / `Y/10` / `on`）。
- 团队模式展示：`Plan: Team 25 · Profiles: X/25 · Active leases: Y/5 · Attachments: Z/10 GB`（不限人类成员，不提示席位超限）。

## 3. 保持不变的契约边界

- 个人本机计数与并发不上报云端。
- `profile-state` 与 `profile-baseline` 同步不受 10 GB 报告附件上限阻塞。
- 最低握手 `apiVersion` 与既有 `use.trace` 优先级、fallback 规则不变。

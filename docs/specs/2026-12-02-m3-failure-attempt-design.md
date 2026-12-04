# M3 失败尝试采集 · 包侧设计

产品来源为 `agilelynx-app` 的 `docs/superpowers/specs/2026-12-02-m3-failure-bundle-design.md`（`f9745f3`）。范围是个人运行显式启用、24 小时本机加密暂存、精确 origin、认证头脱敏、首版外来包只读，以及带身份打开现场所需的本地来源授权。App 维护产品决定、DTO、权限、暂存和导出契约。包侧设计描述 Playwright 调用和验证边界。

## 失败后、页面关闭前

- 每次尝试建独立采集状态，绑定经本次实际启动、原 run 和写入者证实的 project、testId、retry、parallelIndex、workerIndex 和 Profile/实例。parallelIndex 仍选择档案。重试可换 worker 或实例，传递各自身份。禁止从当前 Env Spec、可见档案或成功重试补旧证据。
- `src/index.ts` 的 page fixture 在 `finally` 内截图前调用采集器。context fixture 的 `finally` 在 trace 收尾和弹窗清理前调用同一实例，服务只使用 context 的测试。两个入口共享一次操作和一次交付。采集在第一次符合条件的失败后锁定页面清单，随后沿用原截图、trace 和关闭顺序。
- restore 完成后为当前尝试登记明确的 `context.newPage()` 页面和已登记页面发出的 Playwright popup 事件。初始页、其他 worker、非顶层文档或无法确认来源的页面不会进入清单。已关页或无法证明的读取记缺项。
- 只在实际失败且与预期状态不同时尝试读取。测试超时、取消、启动失败、上下文恢复失败按可确认时点和剩余预算记缺项。采集错误或超时不替换原测试错误，不延长 Playwright 结果或改变退出码。与 App 的最终采集和交付预算须独立固定。现有原生 `use.trace` 优先，现有截图与 trace 收尾不由采集器重开。
- reporter `onTestEnd` 在 worker 采集和 teardown 之后做经过尝试及作用域核验的 App 引用关联。保留 50 条或 2 秒的 signals 冲刷和收尾 ≤5 秒。引用缺失仍正常登记报告。新增证据不传输明文身份、截图或 Trace 正文、缓存路径及错误原文。

## 存储边界

- App 颁发本次 run 的显式授权及一组规范的精确 HTTP(S) origins。无授权时不接触浏览器数据。scheme、host、port 必须都相同。重定向或并发导航在实际页面读存储前再核对 origin，不以子域或后缀匹配。
- 采样前使用原启动证据复验 Usage。API2 只对相同启动键和相同正文发确认，沿 App 幂等入口读取原结果。个人 scoped API3 查看原 attempt，核对原档案、实例和 claim。当前确认无法取得同一有效 Usage 即跳过读取。
- 用已登记的顶层页定位 CDP 目标。独立连接校验原 loopback 端点，并在隔离执行环境用原 loader、frame、执行上下文及精确 origin 验证读前和读后。Playwright 的 tracing 路径只见定位元数据。按页面保留独立 `sessionStorage`，每个已授权 origin 最多写一份 `localStorage`。超限数据留缺项，迟到读回丢弃。
- Playwright 1.64.0/1.64.1 可核当前清理时槽。取已确认的截止并保留至少 5 秒给现有页面收尾。采样上限 1.5 秒，Stage 上限 2 秒，worker 的停止另走既有时槽。时钟、运行版本或剩余时间无法证明时跳过采集。此实现向 App 记录 Cookie 原始范围未证实的缺项。Env Spec 导出认证头脱敏仍由 App 负责。

## App 最小交付

1. 运行登记应返回显式启用的授权引用、精确 origins、有效期及新/旧客户端兼容方式。为 API2 个人和 API3 个人说明 run/attempt 与实际启动绑定；API2 现有 start 没有实例或 claim 证明，不能从 profile 名猜测。
2. 固定仅限本机的证据接收 DTO、鉴权及撤权、版本协商、时限与大小、幂等键，以及错误和不完整原因向量。固定页面与 trace 导航的绑定证明和同源多页规则。限制过期、旧 context、旧 attempt、错 origin 和超量请求。
3. 固定 App 已加密暂存的 opaque 引用如何原子关联 run/project/testId/retry/signal。允许证据先于普通 signal 到达、重复提交和 reporter 缺席，并给出销毁和落地失败行为。禁止将本地明文文件路径作为短期交接协议。

## 最终文件

启用独立文件来源能力后，worker 将原尝试完成边界的无路径证据交给 reporter。原生 Trace 的实际产物对应同一 runner 的头记录。包调用 Playwright 产生的附件须与原始输出字节一致。多候选、无法证明来源及读取变化留缺项。原 Bind 确认后的登记走独立队列，仍受原截止约束。App 负责用户选取后的本机文件和内容核准。

[实施计划](../plans/2026-12-02-m3-failure-attempt.md)

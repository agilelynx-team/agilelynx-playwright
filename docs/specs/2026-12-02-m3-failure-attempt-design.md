# M3 失败尝试采集 · 包侧设计

产品来源为 `agilelynx-app` 的 `docs/superpowers/specs/2026-12-02-m3-failure-bundle-design.md`（`f9745f3`）。范围是个人运行显式启用、24 小时本机加密暂存、精确 origin、认证头脱敏、首版外来包只读，以及带身份打开现场所需的本地来源授权。App 维护产品决定、DTO、权限、暂存和导出契约。包侧设计描述 Playwright 调用和验证边界。

## 失败后、页面关闭前

- 每次尝试建独立采集状态，绑定经本次实际启动、原 run 和写入者证实的 project、testId、retry、parallelIndex、workerIndex 和 Profile/实例。parallelIndex 仍选择档案。重试可换 worker 或实例，传递各自身份。禁止从当前 Env Spec、可见档案或成功重试补旧证据。
- `src/index.ts` 的 page fixture 在截图后关闭页。未来在它的 `finally` 内、截图前调用采集器。context fixture 的 `finally` 在 trace 收尾和弹窗清理前调用同一尝试实例，服务只使用 context 的测试。两个入口共享一次操作和一次交付。锁定失败时的页面清单后读取，不依赖后续普通附件。
- 本轮只在合成测试中实例化采集器。完整接线须在 restore 完成后、测试体开始前设立尝试页面登记。只有 fixture 创建、测试的 context 创建调用或可核对 opener 链的本次页面可以进入清单；不能将任意默认 context 页面、其他 worker 页面、跨域 iframe 或已关闭页补成身份。已退出进程、页面已关、无页面绑定、超时和仅 reporter 可见的失败分别声明缺项。
- 只在实际失败且与预期状态不同时尝试读取。测试超时、取消、启动失败、上下文恢复失败按可确认时点和剩余预算记缺项。采集错误或超时不替换原测试错误，不延长 Playwright 结果或改变退出码。与 App 的最终采集和交付预算须独立固定。现有原生 `use.trace` 优先，现有截图与 trace 收尾不由采集器重开。
- reporter `onTestEnd` 在 worker 采集和 teardown 之后运行。它只做经过尝试及作用域核验的 App 引用关联。保留 50 条或 2 秒的 signals 冲刷和收尾 ≤5 秒。引用缺失仍正常登记报告。明文身份、截图/trace 正文、缓存路径及错误原文均不经 reporter、常规附件、stdout 或桥接文件传输。

## 存储边界

- App 颁发本次 run 的显式授权及一组规范的精确 HTTP(S) origins。无授权时不接触浏览器数据。scheme、host、port 必须都相同。重定向或并发导航在实际页面读存储前再核对 origin，不以子域或后缀匹配。
- 本轮内部原型仅读取合成 `sessionStorage`。输入是已归属尝试的顶层页面清单，内部预算来自测试，非协议定额。按页面身份独立记录，同一个 origin 的两个页面保存两个键值集合。超限页面整项缺失。到期结果丢弃，迟到的读取不能进入结果。原型适配器在受控页面的主执行环境运行。真实接线须在隔离执行环境验证文档身份和 origin，再读取浏览器存储，避免被测页面替换访问器或在导航中切换文档。
- Cookie 保留真实域、路径、安全属性以及有证据的分区。App 固定 Cookie/分区失配的拒绝向量、范围选择和体积上限后再接。localStorage 仅取获准 origin。Env Spec 导出的认证头脱敏规则由 App 固定，包不得拿运行快照原文充当可重放配置。

## App 最小交付

1. 运行登记应返回显式启用的授权引用、精确 origins、有效期及新/旧客户端兼容方式。为 API2 个人和 API3 个人说明 run/attempt 与实际启动绑定；API2 现有 start 没有实例或 claim 证明，不能从 profile 名猜测。
2. 固定仅限本机的证据接收 DTO、鉴权及撤权、版本协商、时限与大小、幂等键，以及错误和不完整原因向量。固定页面与 trace 导航的绑定证明和同源多页规则。限制过期、旧 context、旧 attempt、错 origin 和超量请求。
3. 固定 App 已加密暂存的 opaque 引用如何原子关联 run/project/testId/retry/signal。允许证据先于普通 signal 到达、重复提交和 reporter 缺席，并给出销毁和落地失败行为。禁止将本地明文文件路径作为短期交接协议。

[实施计划](../plans/2026-12-02-m3-failure-attempt.md)

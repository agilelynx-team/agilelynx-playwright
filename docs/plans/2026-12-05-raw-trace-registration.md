# 原生 Trace 独立来源登记实施计划

**目标**　向本地 App 登记真实 Playwright 原生 Trace，保留原件、实际版本和原测试退出码。[设计](../specs/2026-12-05-raw-trace-registration-design.md)

**基线**　包 `378c281e29d02531354db99449897deed885579d`，App `7ece17755ec63e084ef4db2f8976021cf977c573`。App 已验收前阶段的真实报告页、系统面板和焦点。现役旧来源登记与录制前路径结论见 [M3 计划](2026-12-02-m3-failure-attempt.md)。

## P0 · 原生样本

- [x] 用 [隔离驱动](../../test/real-app/raw-trace/run.mjs) 的普通文件测试与两个回环 HTTP origin 录制真实断言失败和 runner 超时，每组另有成功对照。沿用既有原生配置和只读 ZIP 检查。从锁定 Playwright 1.64.1 与独立固定的 1.64.0 分别启动，核对两个实际生产版本。
- [x] 每组 Playwright 退出 1，状态分别为失败、超时和通过。通过项不保留 Trace。每份原件核到一次导航、两次点击、三个实名步骤、原生源码逐字匹配、结构化路径与错误栈，以及三个实际 HTTP 响应正文。合成认证头只出现在主站详情请求，两回环服务各自检查请求归属，录制结束后均已关闭。

在 macOS arm64、Node 22.16.0 上执行。两版都实际使用配套 Chromium 156.0.8078.4，浏览器 revision 1248，原件声明的 Playwright 生产版本各自保持。只读复核四份 ZIP、六项仓内输入和两组各七项安装输入。改动夹具源码但保留原 ZIP 的对照，以及禁用 Python 断言的对照，均退出 1。

从已按仓内锁文件安装依赖的仓根复跑。Python 需 3.9 或以上，须安装 Playwright 对应的 Chromium。

```sh
legacy=$(mktemp -d)
printf '{"private":true}\n' > "$legacy/package.json"
(cd -P "$legacy" && npm install --save-exact @playwright/test@1.64.0)
evidence=$(mktemp -d)
node test/real-app/raw-trace/run.mjs --legacy-install "$legacy" --out "$evidence/recordings"
```

| 生产版本 | 原测试状态 | ZIP 字节数 | 原 ZIP SHA-256 |
| --- | --- | ---: | --- |
| 1.64.1 | 断言失败 | 21324 | `5ba5fb175e32b19a1534a0c85d8771d37eda57dccd370fc2ee8c28d50b358f74` |
| 1.64.1 | runner 超时 | 20902 | `c948a9bb7790752e03633bdeca8b70828d73aa4b27bf1a36bdd1d48227bdfb0d` |
| 1.64.0 | 断言失败 | 21371 | `f3964eb14cc8034de04bd4f51d0ed1fc77742dc7c6a55b89ea6e1897d76c7c51` |
| 1.64.0 | runner 超时 | 20788 | `643aa7efe6d6899aee5cf1e074f3db826fd97ec195848d0aab09be5b8bbc872b` |

此轮净化 `evidence.json` SHA-256 为 `aaf48835a2425ed3944b8b1e24d87392598b79ad6711066d9f2470f91fc335ad`。输出目录保留原始 ZIP、Playwright JSON 和隔离夹具副本，清单只记录结构、状态、计数和摘要。时间戳和监听端口会使复跑原件摘要变化。证据范围限两版配套 Chromium 的合成录制，登记、托管、App 查看／导出及 dev 内核见后续阶段。

## P1 · 消费 App 冻结规范

- [ ] 取得 App 的唯一规范、向量及各自 SHA。仅实现正式声明的能力及现役个人作用域，维持旧 App 与 `file-source-v1`。先以向量覆盖探测缺失或未知、无身份采集、writer 或归属不符、冲突、同键确认和绝对预算。
- [ ] 在 `src/reporter.ts` 和相关客户端模块接对应 signal 及最终原生 TestResult 来源。验证标签相同的自定义附件、临时或更换文件、缺关联或错序结果、成功重试冒充首个失败的附件。用相同原 run 但不同 worker/retry 和原件进行负控，确认既不跨归属登记，也不借新启动补造旧来源。
- [ ] 验证 50 条／2 秒冲刷、≤5 秒收尾和原退出码，运行构建、受影响单测与集成、文案和独立 tarball 安装校验。

## D3 · 真实联合验收

- [ ] 以固定 App、dev 内核和独立 tarball 复用 P0 两个合成 origin。覆盖关闭身份采集、实际 writer、原失败尝试、登记与托管区分、原件删除或更换后的托管独立性和原字节导出。
- [ ] 分别记录受支持的查看版本、仅可原样导出的版本、旧 M3 身份和失败包的拒绝链。App 验证期限和平台本机行为。前阶段 API3 采样异常仍见 [M3 计划 §4](2026-12-02-m3-failure-attempt.md#采样时序异常)。

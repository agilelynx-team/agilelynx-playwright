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

- [x] 消费 App `207dd4c2d9550c3901fb2c1b7917b5a91567b7eb` 的唯一规范 `docs/cross-repo/raw-trace-sources.md`，版本 `raw-trace-source-v1`，SHA-256 `e5011b324858fa8a115c7fc19e0dd6f6cd3d1cb3002ff19444c6bbfe2604c1f4`。[原样分发的消费向量](../../test/vectors/raw-trace-sources.vectors.json) SHA-256 `66458269b43a653d93a24fe49d9bd54c2b8ed1c3a97e7af0dc97ffed2fe01bc3`。
- [x] 在个人 API2 和 scoped API3 原 writer 上异步探测。精确协商且收到原生最终产物证明时，才在对应 signal 附加 `workerIndex`。原生 finalizer 在 ZIP 结束后向同一 Playwright TestResult 附加签封证明，签封绑定原尝试、产物标识与实际版本。证明在 reporter 内存核验，原件路径和签封资料不进入独立登记请求。已审计的生产版本为 1.64.0 与 1.64.1。
- [x] 只有原信号确认后读取原件并独立登记。变更发现文件和普通请求重新发现使原 writer 失效；候选信号的原定位检查有短截止，超过即按普通形状发送。覆盖伪造、双候选、成功重试、原信号拒绝、冲突、同键确认、上下文撤销及迟到正文。
- [x] 构建、354 项单测、文案与导出检查通过。独立 tarball `agilelynx-playwright-0.1.0.tgz` 为 87457 字节，SHA-256 `fa7c965650c1b8e7f1934fa22ff206b4cf981e4a0f20a8bdbe89ac04d7fbbd13`。两次独立安装均逐字匹配 56 个文件，入口、reporter、CLI 和两个分发 schema 可用。安装清单 SHA-256 `195fef8af6e32964a4c4e8f3605a94964b46dd94f32057e51beb1da996ec8af2`。

独立安装用固定 Playwright 1.64.1 跑 [8 项 reporter 集成](../../test/e2e/raw-trace-reporter.spec.ts)，1.64.0 复跑其中两个个人 API 正例，全通过。真实 Chromium 和 Playwright 原件与合成 HTTP 宿主联验，每次失败的原退出码仍为 1。阻塞探测时普通上报完成；未回复的 PUT 在 650 ms 测试收尾预算到达后取消，普通最终 PATCH 已确认，子进程在存活时见证取消。生产收尾仍以 5 秒为全局上限。

全量 E2E 本机结果为 58 通过、8 失败。八项均为既有用例。P0 基线同样未通过两项 M3 teardown 与 show-trace 输出用例。多项目上报在全量中超时，和团队上报一起定向复跑 2 项通过。该全量结果继续保留。

### P0／P1 兼容性对照

固定基线 `9cf6dc6b5e299453a705dabc3df44ca839b8ad7f` 与候选 `5613661a31f91022aed406e3c31d3342ca0267d6` 分别归档，在同一 macOS arm64、Node 22.16.0、Playwright 1.64.1、Chromium 156.0.8078.4 上交替逐项运行。单 worker 每项独立启动。双 worker 按原顺序连同相邻用例运行两轮，保留各套组的浏览器复用。

| 原测试 | 逐项 P0／P1 | 双 worker P0／P1 | 历史失败边界 |
| --- | --- | --- | --- |
| `fixtures.spec.ts` · worker restart after crash reuses same profile | 1/1 · 1/1 | 2/2 · 2/2 | 新 worker 已连上 DevTools WebSocket，`connectOverCDP` 初始化在 30 秒超时，发生在新来源绑定前。 |
| `fresh-storage.spec.ts` · baseline cookies and localStorage present at test start | 1/1 · 1/1 | 2/2 · 2/2 | 外层等待共享的 fresh 子运行 120 秒超时。原日志未保留子运行卡住的操作。复跑通过持有 cookie、localStorage 与一次基线 GET 的原断言。 |
| `fresh-storage.spec.ts` · pages a test opened are closed without freshStorage too | 1/1 · 1/1 | 2/2 · 2/2 | 首项弹窗用例及 `page` 收尾各出现 30 秒超时。后继 worker 的 DevTools WebSocket 已连接，CDP 初始化超时。 |
| `layers.spec.ts` · popup from target=_blank gets the page layer | 1/1 · 1/1 | 2/2 · 1/2 | 两次失败均在弹窗加载和视口断言后，等待 `page.evaluate(matchMedia)` 期间耗尽 30 秒；随后页面关闭。该测试及其运行时依赖的层、CDP 夹具和 Playwright 锁文件在两提交间字节相同。 |

双 worker 分组总计 P0 22/22、P1 21/22。加跑弹窗及其前置用例时，两端各 12/12 通过。另一轮分组两端均为 33/33。底层 CDP 停滞未归因，本次未定位到 P1 代码回归。兼容性验收保留全量差异。
完整 App 验收见后续联合阶段。

#### 并发弹窗与 CDP 诊断

[诊断入口](../../test/spikes/cdp-stalls/run.mjs) 用固定 P0／P1 Git 归档、同一套 Playwright 1.64.1／Chromium 156.0.8078.4，保留原 11 个用例、双 worker、每组两次重复、原断言和超时。只在诊断进程记录本机 CDP 方法、命令编号、页面生命周期与自有进程退出。每组的 `report.json` 对应按 PID 保存的 JSONL，日志省略请求参数、回包正文、完整 URL 和凭据。

```sh
evidence=$(mktemp -d)
node test/spikes/cdp-stalls/run.mjs --out "$evidence/run" --rounds 2
```

带 API 与 CDP 双层见证的结果为 P0、P1 各 44/44。八次弹窗求值均记录 `/target` 导航和 `load`，随后 `Runtime.callFunctionOn` 在 API 入口后 1–2 ms 发出，毫秒级日志记录回执为 0–1 ms，并记录到后续页面关闭。八次故意退出的测试 worker 均由新 worker 连上同一 Chromium，40 个本轮 Chromium 均退出 0。单独的合成传输对照在断连时记录待回包的 `Runtime.callFunctionOn`，载荷被省略。

旧失败没有 CDP 命令记录，不能判定当时求值卡在发命令之前、等待回执期间或回执后的处理。再次失败时，可用 `media-evaluate-start`、同 socket／命令编号的 `send` 和 `receive`、`socket-close.pending` 与 `child-exit` 定位先后。并发弹窗及 CDP 超时继续未归因，原 58/66 和分组中的 P1 弹窗失败保留。诊断汇总 SHA-256 `6f9fd29967d35d7c2924535512444be9ce9447f7e507ba8718c8811939623a27`。

协调独立复核接收 `53e527444863f630749199e032b5353ce3625eb5` 的诊断证据。15 项清单摘要、固定见证源码、180 份见证文件及四份 Playwright JSON 统计吻合。诊断覆盖和断连负控已确认，旧故障未复现且兼容性验收仍开放。

### D1a · 真实本地来源服务

独立构建 App `64bab69a1ea8a603bd5cf0065a09396aa8dee624` 的 debug `test-util,dev-seed` 宿主。D0 规范与向量摘要同上。源码 Git 归档 SHA-256 `31ff4c262966e6660b94daabb084d6f15a92d07308bb3bef6e000953e36de4c5`。macOS arm64、Rust 1.95.0，使用锁定依赖离线构建，设置 `CARGO_PROFILE_DEV_DEBUG=0`。可执行文件 39476352 字节，SHA-256 `8a35d0dc19ac0e78c1fb9a2e0c93b363055b043c1e867a87fca512e9acaebb25`。消费端为原 P1 tarball，独立安装的 56 个文件逐字匹配。Node 22.16.0、Playwright 1.64.1、SQLite 3.54.0。

- 现役安装包直接使用实际发现文件，分别协商个人 API2 和 API3，写入报告和带 `workerIndex` 的原失败信号。真实宿主首次回 201，等值重放回 200。摘要冲突、错 retry／worker／槽位和被替换后恢复的原信号回 409。缺失信号、缺 worker 和另一宿主的 run 回 404，无效 Bearer 回 401，API3 错 context 回 403。
- 本地转发只在读完 App 的第一份 201 后丢回执。安装包再次发送逐字一致的 PUT，两种 API 均收到真实 200。每库只读核对两条密封记录和对应原 writer／信号，摘要的二进制与十六进制均未在密文中命中。匿名个人 API3 以真实 context 绑定 writer，存储工作区字段为空。
- 旧 M3 能力独立返回 `failure-file-source-v1`。相同原件摘要在缺 Stage 的旧路由回 404，随后独立来源仍可等值重放。两库的 Stage 和旧文件来源均为零。两个宿主正常退出，两个代理及宿主端口用新 TCP 连接确认拒连，自有夹具数据已删除。

[复跑驱动](../../test/real-app/raw-trace/verify-d1a.mjs) 从安装了固定 tarball 和 Playwright 的独立项目执行。App 构建与发现入口见其固定提交的 `docs/superpowers/plans/2026-12-05-raw-trace.md` D1a。传入固定原件的绝对路径，样本取 P0 1.64.1 普通断言失败 ZIP（21324 字节，摘要见 P0 表）。

```sh
cp test/real-app/raw-trace/verify-d1a.mjs "$consumer/verify-d1a.mjs"
node "$consumer/verify-d1a.mjs" --app-bin "$app_binary" \
  --vectors test/vectors/raw-trace-sources.vectors.json \
  --sample-zip "$p0_zip" --out "$evidence_json"
```

净化结果 SHA-256 `1064cf508046bf9bc819b30f20ea7e71e2d2b260b6967f597d9eeea6979e5f26`。该轮通过真实 App 服务验证已安装客户端的登记和重放。原 ZIP 提供版本、长度和摘要，报告及尝试归属由驱动合成。真实 dev 内核、原生最终附件与同次报告的整链、托管及查看／导出继续按 D3 验收。

协调独立复跑 `d1b650790163b66a956306e8b932f89b7f1ecc08` 的驱动，通过双 API、未知提交确认、旧 M3 边界及清理检查。14 项输入／输出摘要、固定 App 归档和 56 个安装文件均匹配。D1a 本地来源生产与消费闭环已接收，兼容性验收仍按上节追踪。

## D3 · 真实联合验收

- [ ] 以固定 App、dev 内核和独立 tarball 复用 P0 两个合成 origin。覆盖关闭身份采集、实际 writer、原失败尝试、登记与托管区分、原件删除或更换后的托管独立性和原字节导出。
- [ ] 分别记录受支持的查看版本、仅可原样导出的版本、旧 M3 身份和失败包的拒绝链。App 验证期限和平台本机行为。前阶段 API3 采样异常仍见 [M3 计划 §4](2026-12-02-m3-failure-attempt.md#采样时序异常)。

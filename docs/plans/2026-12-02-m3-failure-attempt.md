# M3 失败尝试采集实施计划

> **实施方式**：按阶段交付。使用 executing-plans，先验证合成边界与原收尾，再接 App 固定契约。

**目标**：在页面或上下文清理之前采集失败尝试，交付可校验的页面归属和不完整结果。

**设计**：[包侧设计](../specs/2026-12-02-m3-failure-attempt-design.md)。TypeScript ESM，零运行时依赖，沿用仓内 Node 和 Playwright 版本。对外字段、暂存、重放权限由 App 维护。

## 1 · 不依赖 wire 的合成原型

- [x] 在 `test/unit/failure-attempt.test.ts` 固定同源双页不合并、不同 scheme/host/port 拒绝、导航后再核对、测试重试和 worker 独立、超限、只在失败后读、采集异常与晚到结果负控。
- [x] 写 `src/failure-attempt.ts` 的内部单次采集器。只消费已经归属当前尝试的页面和测试授权，数据在内存。原型由合成测试显式实例化。
- [x] 在隔离 Chromium 运行合成页面，验证失败页在关闭前可读，关闭后及上下文错误有缺项。核对 page/context 与 reporter 的时序对照。保留 trace、signals 和退出码测试作为回归。

macOS arm64、Node `22.16.0`、Playwright `1.64.1`。`npm test` 264 项通过，`npm run test:e2e` 51 项通过，构建和措辞检查通过。定向入口为 `npx playwright test test/e2e/failure-attempt.spec.ts`。实验使用测试 Chromium CDP 和合成 App API。两个 worker 槽位的四条尝试信号逐条核对了状态、重试和 Profile。子测试保留原失败与退出 1，成功重试跳过采集。普通报告、stderr/stdout、持久化 signals 和 Playwright 错误上下文均未出现合成存储内容、采集异常正文或本地测试 API token。

## 2 · 固定 wire 的本地消费

- [x] 从 `agilelynx-app` `6b534931c9bf9365f7854f02f75eee0b8701b200` 消费 `docs/cross-repo/m3-failure-capture/` 的个人采集 wire v1。固定归档静态检查 10 项通过，含 76 条 HTTP 向量、14 条客户端流程及 Usage、Receipt、signal 替换负控。
- [x] 经唯一合格的个人 run、Capability、授权、私有 WorkerGrant 和实际 start 的 Usage 后才允许 Stage。已接 API2 运行级失效标记和 API3 原 context 核对。Stage 与 Bind 各自用一次绝对截止，包括读响应体和允许的恢复。
- [x] 普通信号落库后，由独立队列 Bind 同一次尝试的引用。保留原生 trace 优先、50 条或 2 秒的信号冲刷，以及 reporter 收尾 ≤5 秒。定向入口为 `npx vitest run test/unit/m3-capture.test.ts` 和 `npx playwright test test/e2e/failure-attempt.spec.ts`。

| App 来源文件 | SHA-256 |
| --- | --- |
| `docs/cross-repo/m3-failure-capture/README.md` | `c6ac009b08c57589f276868eea3f2f5ac4d33f8f16d372b3888105e3e2bcba1a` |
| `docs/cross-repo/m3-failure-capture/schema.json` | `89e71498f382094894615ea22634a63b13d48b8ab7fbc041fb12bfe0ce7b68a2` |
| `docs/cross-repo/m3-failure-capture/vectors.json` | `8c89bca965d53f8dbe034f2f6d9679afb475d88c35fda91b2b88df980471a885` |
| `scripts/test_m3_failure_capture_contract.py` | `dedc85eea9f7f43100dbffdbdf170eb4800f3cfc7832183bfde09dc1ae24c212` |

API2 集成使用回环假 App、两个测试 Chromium 与合成页面状态。四次启动交出四份 Usage，三个失败尝试逐条绑定各自已落库的 signal；成功重试保留原行为。API3 定向测试使用回环 HTTP，覆盖原 context、同一启动键、401 恢复截止和切号拒绝。独立复核的三项兼容性负控覆盖 API3 启动超时后的原 attempt 查询、重名项目的普通报告关联，以及 API2 扩展启动 401 保留原码且仅发送一次。固定归档中替换成功 Stage 的 `usageId` 为未签发 UUID 已触发流程断言。

本阶段构建、278 项单测、52 项集成、措辞及包导出检查均通过。真实页面采集仍由生产方启用后的阶段接线。

## 3 · 真实 App 联验

- [x] 消费 App `b07d9e9901677626f5438248224ba8fe3b4184a3` 的真实 API2 隔离宿主。生产方补充协议导言与宿主说明，schema 和向量沿 §2。协议 SHA-256 `f59a1ae9322ec0ec0db4d9b6b7b31562166d03c0b497113559951a9725316328`。
- [x] 在 `src/index.ts` 的两个 teardown 入口接同一失败尝试。采样在实际时槽余量、原 Usage、顶层文档和精确 origin 通过核验后执行。阶段只采 `sessionStorage` 和 `localStorage`，Cookie 以缺项保存。
- [x] 在固定 tarball 和真实 API2 宿主上验证失败、成功重试、同源双页、授权与原退出码。正向对照只由夹具错开首个带扩展的 start。
- [x] 默认双 worker 的 API2 Usage 缺失已用 App 固定修订复验。
- [x] 用个人 API3 授权隔离宿主验证实际页面采集的诊断对照和五项独立失效边界。
- [x] 复验固定修订后个人 API3 未错开的双 worker Usage。权限、销毁、真实导出、trace 归属及重放按各自门禁验收。

### 固定产物和复跑入口

macOS arm64、Node `20.19.0`、Playwright `1.64.0`。从 App Git 归档以 `test-util,dev-seed` 构建 `agilelynx-headless`。测试宿主为真实本机 REST、MemoryStore、已登记开发签发与开发内核 M152 `152.0.7977.140` build 0。

| 输入 | SHA-256 |
| --- | --- |
| App Git 归档 | `5815dd866261edacdaabc48e81ca965520107db217fa2b4d7b6e625875aabd46` |
| `agilelynx-headless` | `d022f971f3c51ea1d1ed2bd3d46056f099225c465293fa98e8561fecb5597eac` |
| 内核可执行文件 | `20382e34dd1c3dd40235e803c0543c61360172b68d5eb117836e11e3424ed7d8` |
| 安装的 `0.1.0` tarball | `951d11e407a32ea3b9dd85d3bc20c8322b6c27913c25b7d5703f6d46eece9613` |
| macOS 进程见证器 | `1d7bd296443e1c7f58d1ad8a227001466c45ead6c382ea507c88038de4b6caf9` |

在独立安装目录复制 [`test/real-app/failure-capture`](../../test/real-app/failure-capture/verify.mjs)，用 `cc -Wall -Wextra -Werror test/real-app/macos-process-witness.c` 构建见证器。执行下列命令作为未错开复现。追加 `--stagger-starts` 运行同机对照。

```sh
node test/real-app/failure-capture/verify.mjs --app-bin "$AGILELYNX_TEST_APP" \
  --kernel "$AGILELYNX_TEST_DEV_KERNEL" --witness "$AGILELYNX_TEST_WITNESS" \
  --node "$AGILELYNX_TEST_NODE" --playwright-cli "$AGILELYNX_TEST_PLAYWRIGHT_CLI"
```

无授权控制使用同一固定宿主。两个 worker 槽的 4 次真实 start 未发送采集扩展，Stage 与 Bind 均为 0。错开首发 start 的授权对照得到 4 份原启动 Usage，7 次确认复用原键、正文与端点，3 个失败分别完成 Stage 201 和 Bind。成功重试跳过采集。浏览器通过实际见证器核可执行文件，两个同源标签页的值和共享 localStorage 逐项匹配独立页面摘要，其他 origin 与已关闭页给出缺项。真实 App 保留三个加密 Stage 和原 signal 对应关系，保留期 86400 秒。报告、原生 trace、日志与 SQLite/WAL 均未出现合成采集值。两轮 Playwright 原退出 1，reporter 耗时分别约 3 和 11 ms，宿主和子进程正常清理。对照净化日志 SHA-256 `0a6252140cb6e28015597d35519bc92c6397a85cc92636c91f0c30fbfef9846e`。

**未错开复现 · FAIL。** 同一固定包、App 和夹具默认双 worker 运行。4 次首发 start 均返回 200，其中槽 0、worker 0、retry 0 的 `failureCapture` 为 null。只有槽 1 的 worker 1/retry 0 与 worker 3/retry 1 各产生一个 Stage 201 并绑定原 signal，合计 2 Stage / 2 Bind。该驱动因缺一条失败证据退出 1，包没有为无 Usage 的尝试采样或发起新启动。更早一次缺 Usage 落在槽 0 的成功重试，三个失败仍完成 Stage。净化日志 SHA-256 `53acc891c77ff550133da85d71b20edb905dfb21004b06f285331ef828f6233e`。

包构建、296 项单测、58 项集成、措辞和差异检查通过。独立复核复现了文档检查在途失效仍读取，以及普通重连后原 Usage 不再独占两处缺口。最终包将权限检查移到读取前，复验原启动证据，并以本地负控核对失效时无读取或 Stage。真实独立安装使用较低端的 peer 版本；现役包公开入口沿用原定义。

### App 修复后的未错开复验

App `af34c12521cd9d9857d679a52bc8378be8ceb055` 将实例表短暂锁争用在原截止内重新核验。生产方资料 `docs/cross-repo/m3-failure-capture/README.md` SHA-256 为 `dcf29d3a8e88402eb44e72ce8fc5d296c780abb8cf059e025be520678a8f6b64`，wire v1 schema 和向量沿 §2。按上方同一命令，使用原 `fde82e8` 独立 tarball、Node 20.19.0、Playwright 1.64.0 和已登记 dev M152。App Git 归档 SHA-256 为 `2b871ca5ee0c1edf78c6bb58948f8a97d42377f55b608ebadf7a70a80683cc90`，独立构建的 `agilelynx-headless` 为 `5f7d2aa99f1b270fb79ec13e2b043058cb848c138c1a8dc5fc3efa37d00f51f2`。

原夹具继续使用两个 worker 和一次重试，未启用错开选项。驱动另核首发 HTTP 客户端区间的重叠、每个实际 start 的返回 Usage 与原 worker 对应的持久化 Usage，以及同键确认的正文、端点和 Usage 保持一致。成功重试也在四份 Usage 中。无授权轮检查请求缺省采集字段。原候选的 FAIL 保留为对照。

三轮驱动均退出 0。每轮两次首发的客户端请求到响应头区间重叠约 426、431、436 ms。每轮四次 start 均为 200，四份返回 Usage 与四份持久化记录一一匹配，七次同键确认保留原 Usage，三个失败各有一份 Stage 201 和原 signal 的 Bind。每轮无授权对照均为 4 次 start、0 Usage、0 Stage、0 Bind。六次 Playwright 均保留原退出码 1，实测 reporter `onEnd` 为 3 至 10 ms。自有浏览器 CDP 与 App 监听均关闭，宿主退出 0，私有目录已移除。

一次中间复验发现 Playwright 将同一用例的重试分给另一个可用槽。驱动随后按每次实际 `parallelIndex` 核对应 Profile，并独立核用例和重试身份。Usage 摘要比对的两项负控，以及 Node、C 见证器和措辞检查通过。

### 匿名个人 API3 真实消费

固定 App `7ef30493649b7acc2600ca47a63a8eaa76170984`、原 `fde82e8` tarball、Node 20.19.0、Playwright 1.64.0 和 dev M152。固定 App 用独立 Git 归档与 `test-util,dev-seed` 构建。显式 `serve-fixture --fixture-capture-api3 1` 开启匿名个人 API3 测试入口，使用正常 discovery、真实 context 及一次性私有 grant。默认同一宿主仍为 API2。

| App 输入 | SHA-256 |
| --- | --- |
| 源码 Git 归档 | `832b3732246d8a9abc8d7dc53e160d0f8442b1ff63b419a6afb43785fa9e065d` |
| `agilelynx-headless` | `6aeead2dc400cc3ae5c8794b03be55769e3dc62049714dcc7c24a051c05566cc` |
| `docs/cross-repo/m3-failure-capture/README.md` | `1f0ec9ad901e38f04241154bc31b6fb064da152334df445f072346beda21d140` |
| `docs/cross-repo/m3-failure-capture/api3-host.vectors.json` | `4c90a5c0254f360dda7ae0a63ca0143de3a19b474f242a964673e6f11d05e142` |

wire v1 schema 和向量沿 §2。原复验命令追加 `--api3` 执行未错开的双 worker 验收。追加 `--stagger-starts` 运行诊断对照。单项负控追加 `--boundary` 及 `revoked`、`claim-stopped`、`discovery-missing`、`context-changed` 或 `host-stopped`，每项新建独立宿主和目录。

- **未错开 · FAIL。** 两次复现的首发客户端区间分别重叠约 418、363 ms。两次各有 4 个 Start 200。同为槽 0、worker 0、retry 0 返回 `failureCapture:null`，落库各 3 Usage、2 Stage 201、2 Bind。原 Playwright 退出 1，驱动按四份 Usage 门禁退出 1。无授权对照均为四次启动、零 Usage／Stage／Bind。App 负责定位 scoped 签发和确认，候选源码仍含一次性实例证明探测。
- **错开诊断。** 四次启动各返回独立 Usage，与四条持久化记录一一匹配。七次确认逐项匹配原 attempt、Profile、instance、claim、CDP 与 Usage。有三条 Stage 201 和三条原 signal 的 Bind 200。同源双页、成功重试跳过采集、另一精确 origin 和关闭页面的缺项均通过。Stage 和 Bind 的最长客户端至响应头耗时约 2.2、3.3 ms，直接测得 reporter 收尾约 23 ms，原 Playwright 退出 1，驱动退出 0。
- **独立失效。** 撤销项目采集资格后原 CDP 仍实际返回 M152 版本，新 Stage 被拒绝 409。错 context 和未授权精确 origin 各返回 403。用原 claim 完成 stop 后 CDP 关闭，新 Stage 为 409。发现入口缺失、换到确实返回不同 context 的第二真实宿主、原宿主 SIGTERM 三项同样通过。五项各仅有一次真实 start、零包 Stage／Bind 请求与零落库 Stage，原退出码均为 1。第二宿主无启动、无 run、无 Usage，前后两宿主的自有进程和目录均清理。

范围限匿名个人 dev API3。团队、A5 和尚未启用的 trace／screenshot 文件来源另行验收。

### API3 Usage 修复复验

固定 App `a66b296ee286bb8707dbbe3b59abe17a4e2c9b15`，独立 Git 归档以 `cargo build --locked --offline --features test-util,dev-seed --bin agilelynx-headless` 构建。生产方在原签发 250 ms、确认 150 ms 和 Start 截止内重试短暂争用，重试前释放相应锁。原 wire v1 与 API3 宿主向量摘要沿上文。

| App 输入 | SHA-256 |
| --- | --- |
| 源码 Git 归档 | `f56b43eb0fea7dc418c958de4b53b0dc4fc79c3773c8ecbc8f943023042077fa` |
| `agilelynx-headless` | `77cbc7b34b47d667f085b35326b6770b9824a646e9df76b38344e630f7aa289e` |
| `docs/cross-repo/m3-failure-capture/README.md` | `c2174873a2dde10c387428c2c091dde1c1dba11dc0126cb67142e485f3d9baee` |
| `docs/cross-repo/m3-failure-capture/api3-usage.vectors.json` | `57cd81c102508127d10438d1534629835c8afa250f81b83a229f99ede7630319` |

原 `fde82e8` tarball、Node 20.19.0、Playwright 1.64.0 和 macOS dev M152 上，按上方 `--api3` 命令用 `ae152e0` 未修改驱动连续三轮通过。只扩充净化诊断后再跑五轮，原页面及 Cookie 断言均保持。八轮各得到四次 Start 200、四份与持久化记录逐一匹配的返回 Usage、七次原身份确认，以及三次 Stage 201 与三次原 signal 的 Bind 200。无授权轮各四次 Start、零采集。各轮保留 Playwright 原退出 1，驱动退出 0，宿主、浏览器、监听和隔离目录清理通过。原 `7ef3049` 的并发 FAIL 保留为历史对照。

五项独立失效与默认 API2 全部复验通过。原 claim 停止后，包侧仅发送原始 start，操作者按字节重放原 POST 返回 409 `team_instance_changed`，响应无旧 CDP。原 attempt GET 为 200 `started`，instance、claim 不变且 Usage 为空。原 CDP 已关闭且查无运行档案。受控的等待中停机、取消和预算耗尽使用生产方专项向量与测试。

按生产方工具链 Node 22.16.0、Playwright 1.64.1 额外独立复跑五轮，全部沿未错开调度通过。十三轮首发的客户端至响应头区间重叠约 390–426 ms。扩充诊断的十轮均逐项确认双页、共享 localStorage、来源缺项、Cookie 值为零及 `unsupportedCookieScope`。生产方先前一次页面和 Cookie 组合断言失败在本轮未复现，现有回执只记录组合失败，原因仍待原现场证据。代码只有成功读到页面后才生成 Cookie 作用域缺项，组合失败无法单独归因于 Cookie。此轮仍限匿名个人 dev 宿主。

## 4 · 最终附件来源登记

包基线 `9e78e46cbbd717f077d16cbf25813d0881254b5a`。唯一 wire 来源为 `agilelynx-app` `5da129dfabb5378c74bcfd057fce6c3dc652ee12` 的 `docs/cross-repo/m3-failure-capture/file-sources.md`，版本 `failure-file-source-v1`，SHA-256 `4b1d6c33100cda6071977cecd0a5695c6fa0b5959117b0b4157886199f77b887`。[固定向量](../../test/vectors/m3-file-sources.vectors.json) SHA-256 `7b63bd1452dd2f672766d7508530506db55d6f95eac953c298f26a5b21423e43`。原采集 wire v1 延续。

- [x] 用固定向量验证精确探测、原宿主及 context、成功回执、可确认的 404 或未知结果，以及一次同键同正文确认。在普通报告和原采集均可独立运行的前提下接入。
- [x] 仅从原尝试实际最终附件的生成和完成边界取得来源。绑定同一 Stage、worker、project、retry 及最终结果。同类多候选、文件更换、未知生成版本和预算耗尽留缺项。原生 Trace 优先。读取以固定文件句柄为准，路径不进入新增 wire。
- [x] 从原 signal 的成功 Bind 接登记，保留 50 条／2 秒冲刷、原退出码和 ≤5 秒收尾。合成负控覆盖错尝试、普通附件仿冒、读取变化、过期、拒绝回执和放弃确认。
- [x] 独立打包并以固定 App 在 macOS dev M152 复验个人 API2／API3、两 worker、重试、无 grant 和停止及 run 完成后的登记。记录实际生成版本和已密封登记与原信号的关系。本机选文件、内容核准、原生查看／导出及身份重放按生产方阶段分别验收。

生产方 `642bf48` 的 `docs/cross-repo/evidence/2026-12-04-m3-api3-usage-round-2.json` 对应上节历史组合失败，SHA-256 `3d66cb94b196d1198cb587db0cf9e96c00dc8d079e6efa648e4fab42e279b5fe`。缺失的逐 Stage 字段无法恢复，保留本仓逐项净化诊断。

### 真实登记回执

独立 App Git 归档 SHA-256 `eb4e70a1da043617d70a8712010b1f6499905b3d842c2708ec65e3c78d7ebed3`，隔离构建的 `agilelynx-headless` SHA-256 `9c7140cbeda82c18a3a8f9a2c244ce3db7f036dd7819227ebbfd39763a7695e9`。通过 Node 20.19.0、Playwright 1.64.0 独立安装最终 tarball，SHA-256 `5f91837a731b06a80084b900a9c75100169580e80de109e311a71d42d1a8ac9c`。原复验命令追加 `--files` 跑 API2，追加 `--files --api3` 跑个人 API3。

每版均为四个实际 start、三个原 Stage／Bind，并取得三个原生最终 Trace ZIP 和一张由包 fixture 调用 Playwright 生成的 PNG。独立验证读取实际归档头的生成版本 1.64.0，将长度和 SHA-256 与请求逐一比对，再核已密封登记关联原 run、signal、Stage、实际 worker、槽位及 retry。所有登记在原 CDP 关闭且 run 完成后发出，SQLite/WAL 未出现摘要明文。无 grant 轮均零文件能力探测、零登记，Playwright 原退出码 1。构建、315 项单测、58 项集成、文案与差异检查通过。版本未知及来源无法证明的普通自定义附件留缺项。

协调已接收包 `1174cbab9325f98d24cdfac151c228ede7d11c72` 的登记子阶段。独立重建、315 项单测和 4 项驱动负控通过，核对 33 项输入、17 份证据和 2 份索引。最终安装 52 个文件与 tarball 一致，独立构建的 46 个 dist 文件逐字一致，五套安装的 248 个文件索引均吻合。固定夹具保留。App `aa71cfb` 已复核本机底层，后续 Trace 内容和主窗状态见 §5。

### 采样时序异常

一轮早期文件批 API3 首次在原确认数 6/7 失败。该轮 4 Usage、3 Stage、3 Bind，槽 1 的 worker 3/retry 1 暂存零页、零 origin，缺项为 `timeout`、`originChanged`、`pageClosed`。停止和清理通过。仍发布 Stage 表明初次 Usage 复验成功；缺少的是一次完成的页内确认。该轮未采集确认开始或 CDP 阶段时序，尚不能区分页内确认前的 CDP 等待与已开始确认的超时。原失败日志 SHA-256 `f17feb0b94041fa7bc3946b0e8bf72565aa40cccfb50afff15bc2e0c08972fc0`。

同一 App 上用原 `fde82e8` 和文件批包各一次无插桩对照，再用各自隔离的 [时序诊断副本](../../test/real-app/failure-capture/instrument-sample-timing.mjs) 各三轮，均保持原断言和未错开调度。初次确认约 4.6–6.0 ms，余约 1494 ms。旧包一次槽 1 重试在 CDP 目标连接完成至隔离世界返回之间约 262 ms，仍完成采样和确认。文件批的诊断轮全部先结束页面采样，后发文件登记。八轮对照未复现超时。采样异常继续开放，当前失败证据无法区分原因，历史 `642bf48` 也仍未归因。

## 5 · 原生 Trace 路径调研

锁定 Playwright 1.64.1 的公开配置不能在录制前为普通测试的原始失败 Trace 排除路径。关闭源码、附件、截图和快照后，普通断言和 runner 超时仍保留 runner 步骤／错误及浏览器调用栈路径。原生 Trace 优先和登记契约延续。[五组对照、可复跑入口及原件摘要](../spikes/2026-12-04-m3-native-trace-paths.md)

协调已接收包 `def70405fc3843e4bbcac4ff8c2aa95ceb4d6bd6` 的调研子项。独立复核比对 10 项输入和 8 份原始 ZIP 的长度与摘要，逐件运行只读检查器，结果与固定清单一致。复核沿用五组原始录制，文案与差异检查通过。

协调已接收 App `285648057456685eebae8d3a1c39a8494beba51d` 的 macOS 主窗 Trace 选择与预览接线子项。独立复核通过 82 项 Rust、369 项前端和 11 项契约检查，以及真实 WKWebView、主窗 IPC 与程序注入文件面板结果的联验。该联验覆盖原字节的查看与导出。生产方依据为同提交的 `docs/cross-repo/failure-bundle-archive.md` M3.3 与 `docs/cross-repo/m3-failure-capture/file-sources.md`。

App `95a8327` 的有限正例保留。真实报告页和系统文件面板操作由 App 继续验收，常规 Trace 内容准入由 App 提出待决方案。普通断言、真实服务器响应、多动作和 dev 内核请求头仍待实证。若有上游录制前路径控制，包需固定生产方版本并交同组原件。M3.4 带身份打开现场和 §4 的 API3 采样异常仍开放。

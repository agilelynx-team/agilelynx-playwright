# 2026-11-19 · 定价 B 包消费执行计划

状态：P1/P2 本地实现、最终本地/mock 验证、review、提交及普通 push 已完成（`f02109b`），真实包消费验收未完成。责任仓 `agilelynx-playwright`，实现基线 `feat/m2-package` / `55cfed992e79330a72ac20d9f725a4dfe889a18e`。提交/push 收尾授权替代此前禁止提交/push；仍不授权合 main、部署、真实收款/平台、远端迁移、tag、npm 发布、转公开或解除 noindex。

## 依据与实现边界

- 产品数字唯一来源：`agilelynx-app` 的 `PLAN.md` T4（档案/设备额度）与 T11（B 价格、个人账号订阅）。owner 2026-11-19 已定每设备本地档案库分别计数，同库换账号/重登不清零；Personal 到期后仅免费额度内档案可新启动，其余保留数据并锁定启动，替代旧“存量全可启动”建议。
- owner 已明确产品未发布、无用户：不安排存量用户迁移、重登通知或祖父兼容；旧 API2 合成输入仅保护接口防御行为，不构成存量用户任务。
- app 负责本地门禁、可启动集合及只读状态；server 负责可信权益。P2 设计输入为 app `docs/superpowers/specs/2026-11-19-profile-device-entitlements-design.md` 执行修订 v0.5（读取 SHA-256 `98b87c63eb66367c17003555786ee00aa523512093de7483a39b5c49f76ec040`）、`docs/superpowers/plans/2026-11-19-pricing-b-implementation.md` 及 `docs/cross-repo/2026-11-19-pricing-b-implementation.md`；server 权益设计见其 `docs/cross-repo/2026-11-19-profile-device-entitlements.md`。这些来源不替代精确接口与实际实现证据，价格 B 不等于批准旧草案的全部技术方案。
- 锁针对新启动，同模式活实例重连不新增启动占位；running/pending 占位、可用集合与 selection CAS 由 app 兜底。包不根据只读锁定状态自行阻断重连，不实现集合选择或并发门禁。
- 包只通过本地 `/api/v1` 消费 app，当前要求 `apiVersion >=2`；不创建/计数档案，不保存许可票，不新增付费 HTTP 外联或支付流程。新 code、字段及兼容规则按生产方已交候选适配，不采用未交命名。
- 本地 401 仍仅表示 Bearer 鉴权失败；许可/额度/锁启动错误不触发 fallback，不新增重试。fallback 保持既有三个 code 的白名单；现有 `keychain_timeout` 单次重试和 CDP 清理预算不变。
- 原 Task 10 的真 app、GUI、N−1、基线、新示例、断网及 tag 缺口独立保留，消费方原表归 app `examples/playwright-basic/README.md`；mock 回归与提交/push 不关闭这些门禁，不重复 pack。

## 已接收的本地候选契约

来源：`agilelynx-app` 的 `docs/cross-repo/local-api-shape.md`，修订 `2026-11-19-p2.1` 候选仍未冻结，API 路径 v1 / `apiVersion:2` / app `0.1.0` 不变；当前读取版 SHA-256 `cffb94d12cce56efd8b3be173cb1926006bca35eb50fcc3873089e682f2ee564`。精确形状及生命周期判据由该来源维护，不由相同 app/API 版本推断增量路由可用。

生产方交付：app `docs/cross-repo/2026-11-19-pricing-b-implementation.md`，`main/d6c8a5c` 工作树，当前读取版 SHA-256 `e56d28fe555de83b734c37dcbfc941858faf331c63f927bc347a9a9f8cd37542`；后继只补 S2 消费/严格 v2 合同及购买边界，本地字段未新增。app p2.1 的 3 项契约测试、API 23 / 路由 6 / 禁词 3 通过（实际 HTTP + 假内核）。生命周期补证已接：

- 模型 20 项：独立连接选择/start 真实线程竞争 16 轮、重开同库保留偏好、旧 token 不清新认领及晚到创建不发布。
- 六实例 HTTP 1 项：降级后六个运行假内核均存活并占位；未运行但在 Free 默认集合内的目标仍回 402，显式 stop 到空位才允许新启动；7 份哨兵数据/密钥保留。
- 恢复 3 项：原孤儿回收、PID 复用保护与仅清未发布操作目录；不据此宣称真实 GUI 崩溃、重启或系统钥匙串已验。
- 重连 2 项（含已复现失败后的红绿修正）与相关 96 项假内核/HTTP回归：只复用 app 持有的同模式存活 child，自动化另在 2 s 内复核端口与 WS 路径；失效但仍活回既有 `kernel_timeout`，保留原进程/claim，不自动 stop/spawn。复核期间退出可回 `kernel_crashed`；任何新 spawn 均重新过资格和新 UUID 认领。

以上为生产方定向本地结果；历史全库 377 项不代表后续新增测试已全库重跑，不是包联合、真 app / GUI / N−1 或跨平台验收；协调只核源码/摘要/文档，不代表重跑上述测试。

合成向量：app `docs/cross-repo/profile-access-v1.examples.json`，SHA-256 `c11f642182c0db09f5943a676dc0facc0ab730754bf82507e0fdf113ce6e8c0b`，本仓[原样副本](../../test/vectors/profile-access-v1.examples.json)及[来源/更新规则](../../test/vectors/SOURCE.md#profile-access-v1)。测试只读本仓副本，不依赖 app 检出目录；两仓本次已显式核对字节一致。

- `GET /api/v1/profile-access`：Bearer，只读，无取票、钥匙串或内核副作用；`schemaVersion:1` / `scope:device_local_library`。精确 DTO 与样例由该来源维护，包的对应类型及防御性解析见 [profile-access.ts](../../src/profile-access.ts)。
- 已知 state 为 `anonymous / authorized / unavailable / device_ineligible / policy_pending`。设备无资格的明确上限 0 与策略 pending 的未知上限分开诊断；二者不授不限、不接受陈旧行资格、不降为匿名。普通档位保持原消费方式，未识别枚举仍失败；企业旧票策略待定，包不自定启动/新增规则。
- 新启动失败：402 `profile_locked` / `device_ineligible`、503 `entitlement_unavailable`、409 `entitlement_changed`；401 保持 Bearer。包增加不同提示，不自动重试 / fallback，不混用本库档案锁与设备无资格。stop/status 与已有同模式实例重连不被包侧快照拦截。
- 四种新错误严格仅含 code/message，无 reason、设备数或 retryAfter；资格行 reason 为三个已交拒绝或 null，未知行 reason 保守失败。`policy_pending` 仅为 state，`entitlement_changed` 不作为行 reason。`ticket_unavailable` 保留原可选详情，409 账号会话 unauthorized 不触发 401 的本地 Bearer 恢复。
- doctor 展示本库数量、明确上限及目标档案的新启动资格；不按本库数量推算资格、不修改选择、不表示取票必成功。未知版本/范围/状态/限额种类、缺字段或目标资格缺失均诊断失败；不可用权益不展示旧“不限”。旧 API2 缺增量路由时退出 1，不静默通过，也不提高全包握手版本。
- 已按 p2.1 逐字段/完整样例核对，运行时实现无需再改；补生产方向量的 HTTP/CLI 回归。只完成本地/mock 消费；app/server 候选接线不代表最终兼容证据或真实消费窗口，精确候选修订后须重新核对。
- 初始业务拒绝的本次认领/pending 与子进程归 app 管理，包报原错误，不自动 stop、删档或换档；409 中途变化不能推断从未触过子进程。网络断开/超时不等于未执行或已清理，保留原会话清理预算，不扩张自动重试/fallback。
- `kernel_timeout` 不统一表示已停止：新 spawn 就绪超时清该次 child，旧端点复核失败保留旧实例。包当前初始 catch 仅对 keychain_timeout 自动 stop，与候选分工相容；已修正旧的“start 失败没有运行实例”注释，未改执行逻辑，不对其他实例强停。

## 文件与消费位置

| 文件 | 当前消费 / P2 落点 |
|---|---|
| [client.ts](../../src/client.ts) | 新增 `profileAccess()`，通过既有 Bearer 请求与版本/字段解析返回快照；无创建/复制/导入方法，不由 `tier` 猜额度 |
| [profile-access.ts](../../src/profile-access.ts)、[index.ts](../../src/index.ts) | 候选快照类型、版本/字段校验与公开类型导出；不缓存或执行权益策略 |
| [session.ts](../../src/session.ts) | `openWorkerSession` / `startProfileReady`；失败 code 保持原样，默认拒绝 fallback；锁定不能被 `keychain_timeout` 重试吞掉 |
| [cli.ts](../../src/cli.ts) | `baselineSave` 共用 start；`doctor` 只读查询并按精确响应诊断，不启动内核。无资格信息时不把现有 doctor 通过等同于可启动 |
| [errors.ts](../../src/errors.ts) | 四个候选错误有独立提示；原样保留 code，不发明额外详情字段，区分设备数错误、设备无资格与档案启动锁 |
| [README](../../README.md)、app 消费者示例 | 文档只描述实际交付行为；示例由 app 修改，包提供批准接口的消费回执，不绕过档案库额度 |

## 执行任务与估算

估算为工程工作量，不含等待契约、现场环境或 owner 审定的时间。

### P1：现有拒绝边界回归（约 1–2 小时）

- [x] 核对 client/session/CLI/error 及现有测试：`fallback-eligible.test.ts` 覆盖已知禁止项；`client.test.ts` 覆盖 401 重读一次和设备错误字段；`cli.test.ts` 覆盖 doctor 不 start；`keychain-timeout.test.ts` 覆盖受限重试。不复制这些充分覆盖的用例。
- [x] 在 [license-denial.test.ts](../../test/unit/license-denial.test.ts) 使用真实本地假 API，通过公开 worker 与 CLI 入口补未覆盖边界：未知结构化拒绝在不同非 401 HTTP 状态下不 fallback/不重试；既有设备额度错误不 fallback；`baseline save` 报错且不写基线；doctor 的未知许可拒绝退出 1 且不 start。测试用未知 code 仅为测试哨兵，不注册新协议。
- [x] P1 原 7 项特征回归在当时实现直接通过，未发现需改源码的缺陷；本轮追加的精确候选用例归 P2，不重开 P1。

可捕获的回退：扩大 fallback 为“所有 4xx/5xx/所有错误”、为 start 泛化重试、吞掉未知错误、baseline 失败仍写基线、doctor 将许可失败显示为成功或发起 start。

### P2：精确契约到位后接线（约 2–4 小时）

- [x] 核对 app 当前 API2 增量、完整 DTO、五个已知状态及四个新启动错误；p2.1 样例和上节生产方本地生命周期证据已接。
- [x] 按已交候选先写失败回归，再修改 `client.ts` / `errors.ts` / `cli.ts` 并增加快照类型/校验模块；不改 `session.ts` 的启动流程或 fallback 白名单。
- [x] 以 mock 验证 start 与 baseline 的四个拒绝、同模式已有端点消费、只读诊断、401 分离及未知版本/状态/限额；README 与原候选记录已更新。未覆盖的生产方生命周期场景见下表。
- [x] build、完整单元、集成、措辞、链接及类型/ESM 导出检查通过。
- [ ] 核真正启动中 409 交错、完整身份/购买/权益/启动业务联合与真实 app 结果；O16 已接受技术范围不重开，企业首次发布规则及生产离线策略待生产方收口，真 app 窗口另由 app 安排。

## 生产方输入：已接收与未验

| 输入 | 消费要求 |
|---|---|
| 接口与兼容 | p2.1 完整 DTO / 404 空体 / 缺字段 / 未来 schema/字段 / 无目标行样例已消费；真实 app 联合未验，不新增存量兼容任务 |
| 启动失败 | 四个 code/HTTP、精确最小错误体、失败阶段/清理分工及生产方假内核证据已接；启动中 409 的真正交错仍未验，不据映射测试推定已过或超时未执行 |
| 可启动集合 / 重连 | app 的重连/stop、降级占位、选择/start 竞争及恢复本地证据已接，范围见上节；包 CDP/基线回归保留，真实应用及并发现场仍缺，包不选档、删档或解锁 |
| 权益时效 | 在线/离线有效与截止、未知或旧缓存响应、切账号/设备变化、企业兼容；不把票 TTL 当权益期，不从缺字段推导不限 |
| 消费验收输入 | 同一 app 构建的允许/锁定/未知/过期及 401 样例；本地 mock 与实际实现证据、示例矩阵如何准备合法档案；真实窗口须另行确认 |

未决门禁由生产方收口：企业文件票目前在 app 候选中进入 `policy_pending`，企业首次发布的启动/新增规则仍由 app/server 确定，包不设置祖父规则或自行授权。2026-11-19 已核 app/server 原交付入口：O16 绑定代次 ABA / J1–J3 合成技术联合及 app `463449a` 的 tickets 精确独立补证均已互核接受，不再列作缺失或要求重跑；具体范围由两仓 `docs/cross-repo/2026-11-19-pricing-b-implementation.md` 的 O16 专项 / R4 维护，本包未代跑。O16 总项、完整业务与真实现场仍开放，未覆盖同 fixture 的真实会话轮换；app 本地代次不能替代服务端吊销。权益签名与普通缓存方向、生产离线期限/撤销仍待 owner 选择，候选缓存不等于生产离线批准。

## 验收矩阵

| 场景 | 预期 | 本轮状态 |
|---|---|---|
| 未知结构化拒绝 + fallback 已开启 | 原错误可见、start 一次、不转 Playwright | P1 PASS，403 / 500 |
| 既有设备额度拒绝 | 保留 code/reason、无自动重试或 fallback | P1 PASS，402 / 既有 reason |
| baseline start 被拒 | CLI 退出 1、保留错误、不写基线 | P1 PASS，以上三种拒绝 |
| doctor 许可查询失败 | 只读、显示失败、退出 1、不 start | P1 PASS |
| 本地 401 / keychain_timeout | 既有重读/单次重试边界不变 | 原回归在完整单元套件通过 |
| 精确锁新启动 / 只读资格 | 可理解提示；锁定或未知不静默通过；不访问支付服务 | P2 mock PASS；四个错误无重试/fallback，doctor 无写请求 |
| 设备无资格 / 企业策略 pending | 前者显示明确 0 并保留身份；后者显示未知，均不授不限或接受陈旧可启动字段；不改变普通档位 | 增量定向回归 PASS |
| 同模式活实例重连（含 baseline） | app 持有的 child 存活、同模式且自动化端点复核通过才复用；旧端点不授新 spawn 例外 | 包 CDP/基线回归保留；生产方重连/失效端点定向证据已接，包仅修注释，真 app 仍未验 |
| running/pending 占位 / selection CAS 竞态 | app 保证原子门禁与集合一致；包不自行选档或泛化重试 | 拒绝 mock PASS；生产方模型/降级占位定向证据已接（上节），不替代真实并发 GUI |
| 启动中 `entitlement_changed` 409 真正交错 | 包报原错误，不重试/fallback；app 管本次认领/子进程 | 包拒绝与生产方映射/原语证据已接，实际启动中交错未验，不能由模型/降级测试核销 |
| Personal 到期 / 集合切换 / 离线 / 企业 | 生命周期与门禁归 app/server | 包快照 mock 与 app 降级数据保留本地证据已接；真实生命周期、企业策略及生产离线仍待 |
| 未知或损坏快照 / 旧 API2 缺路由 | 不把未知/缺字段当不限或许可；doctor 失败而非假成功 | P2 mock PASS；未来字段可忽略，未知行 reason 不显示成功 |
| p2.1 完整生产方向量 | 六 DTO 与旧 profiles、404 空体、缺字段/未来版本/可选字段/删除目标、最小错误体及 409/401 分离 | 18 项本地 HTTP/CLI 消费回归 PASS；不证明 app 生命周期实现 |
| 真 app / GUI / N−1 / 新示例 / tag | 原 Task 10 独立证据 | 未执行、未关闭 |

## 验证结果

环境：2026-11-19，macOS 26.6.2（25G83）arm64；Node `22.16.0`、npm `10.9.2`、Playwright `1.64.1`。P2 修改 client/CLI/errors/入口并新增只读快照模块及测试；`session.ts` 仅修正重连清理注释，执行逻辑、Env Spec schema/向量、版本与依赖未改。原 11-17 tarball 不包含本轮 P2，不据源码验证改写旧产物身份。

| 命令 / 检查 | 结果 |
|---|---|
| 定向 TDD 回归 | 实现阶段两状态/设备错误增量先失败后通过；最终完整套件包含拒绝 19、快照 25、导出 2 项，普通状态及未知枚举保护通过 |
| `npm run build` | PASS，退出 0 |
| p2.1 向量定向回归 | 1 文件 / 18 项 PASS；消费生产方完整样例，现有运行时代码直接通过，无需制造实现变更 |
| `npm test` | `f02109b` 实现候选：14 文件 / 230 项 PASS，0 skipped；2.53 秒，含五 state、四权益拒绝、401/票409、只读 doctor、重连及初始 kernel_timeout/kernel_crashed 不盲停回归；部分用例启动测试 Chromium |
| `npm run test:e2e` | `f02109b` 实现候选：48/48 PASS（26.3 秒），完整假 HTTP/CDP 集成；非真 app 验收 |
| 类型 / 构建导出 | 完整单测包含公开类型检查；构建后 ESM 主入口/reporter、`profileAccess()` 及错误提示检查 PASS |
| 重连清理注释核对 | `session.ts` 去注释转译前后 SHA-256 同为 `fad9a6823c432b78f60d87edf45e866bb3b0a55d554b97cd367af915ed1da531`；运行逻辑未改，最终套件已重新验证 |
| `npm run lint:words`、文档链接/锚点、`git diff --check` | 精确暂存快照 PASS；措辞 16 files / 1 条既有豁免、品牌 5 files；提交文档无未暂存文件链接依赖 |
| 最终独立 review | 精确 17 路径暂存批次无实质问题；已核 DTO、保守诊断、重试/fallback/清理、隐私、公开类型、测试清理及 CI 自包含。实际 app 验收不在 review 范围 |

原始测试日志保留在本地忽略产物中（`p2-*.log`、`p2-state-increment-*.log`、`p2-1-vectors.log`、`p2-1-unit.log`）。p2.1 只新增本地向量副本、消费测试与文档，未改运行时代码；未跑真 app、GUI、N−1、支付 sandbox/真实交易或远端操作，未重 pack/发包；不宣称 server 权益或 app 门禁已完成最终验收。

## 提交与 push 收尾

提交范围：P1/P2 的 `src/{client,cli,errors,index,session,profile-access}.ts`、相关单元/HTTP/CDP/类型回归、测试假 API、生产方向量及 SOURCE、README 的 P2 用法/错误说明、本交付记录。`session.ts` 为注释澄清，无启动逻辑改动。补充 `kernel_timeout/kernel_crashed` 初始拒绝的 worker/基线回归，明确只发一次 start、不盲目 stop 或 fallback。

`f02109b` 未纳入的继承 AGENTS/迁移文档、旧 Task 10 计划/设计/readiness 和 README 入口增补，现按 owner 后继同步授权独立审查入库，结果见[迁移结果](codex-migration-result.md#本地变更同步2026-11-19)。忽略目录、dist、日志和 tarball 不入提交；新文档提交不改变旧产物身份。

最终 build、完整单元、完整 `test:e2e`、措辞、类型/导出及业务矩阵已在从暂存区导出的精确候选通过，结果见上表；复用锁定版本的本地依赖，未创建业务分支或真实应用进程。结果落文后仅再核文档，所有运行时/测试输入摘要保持与已测快照一致。未收到本轮可用真 app 消费窗口，不操作真实档案或钥匙串。

已完成 `f02109bd5907d6f70f2288366e3e37882a11027e` → 私有 `agilelynx-team/agilelynx-playwright` 的 `origin` / `refs/heads/feat/m2-package`，推后远端 SHA 一致；[该提交 CI](https://github.com/agilelynx-team/agilelynx-playwright/actions/runs/44481567747) Ubuntu/macOS/Windows 全绿，无部署/发布步骤。本地无额外 Git hooks，未合 main 或强推；后继文档同步必须单独核对自己的 CI，不以本次提交/push 宣称发布或现场验收通过。

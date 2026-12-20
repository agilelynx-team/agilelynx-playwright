<img src="https://agilelynx.dev/brand/lockup-2x.png" alt="Agilelynx" height="48">

# @agilelynx/playwright

在 Agilelynx 桌面应用里钉住的浏览器内核与档案（Profile）上跑 Playwright 测试。包提供：

- `test` / `expect`：替换 `@playwright/test` 的导入，`context` / `page` fixture 连到应用启动的 Profile；
- reporter：把运行与每个用例的结果登记到应用的「测试报告」页；
- `agilelynx` 命令行：保存登录态基线、环境自检。

## 术语

包的 API、文件名与本地 REST 用英文术语；应用界面用下列名称。

| 包里的术语 | 应用界面（English） | 应用界面（中文） |
|---|---|---|
| Env Spec | Test scenario | 测试场景 |
| Profile | Profile | 档案 |
| baseline（基线） | Sign-in state | 登录态 |
| kernel（浏览器内核） | Browser version | 浏览器版本 |
| run | Test report | 测试报告 |
| ticket | License ticket | 授权票 |
| install-id | Device ID | 设备码 |

应用侧栏有四项，底部是账号：

- 「档案」（Profiles，页头 Browser profiles）：新建、删除 Profile；
- 「测试场景」（Scenarios，页头 Test scenarios）：Env Spec 所在，含「浏览器版本」标签页；
- 「接入」（Connect，页头 Connect tools）：Playwright 插件、CDP、MCP 卡片；
- 「测试报告」（Reports，页头 Test reports）：reporter 登记的运行显示在这里。

## 要求

- Node `>=20.19`（Playwright 配置文件以 CommonJS 转译时需要 Node 的 `require(esm)`，20.19 起默认可用）。
- `@playwright/test` `>=1.64.0 <2`（peer 依赖）。
- 已安装并运行的 Agilelynx 应用，本地 API `apiVersion ≥ 2`。版本过旧时报 `app_too_old`。
- 平台：macOS、Windows。其他平台需要用 `AGILELYNX_APP_DATA_DIR` 或 `appDataDir` 指出应用数据目录（见下）。

## 安装

正式发布后：

```sh
npm install -D @agilelynx/playwright
```

预览期（`0.1.0` 正式发布前，安装 `preview` dist-tag）：

```sh
npm install -D @agilelynx/playwright@preview
```

`@playwright/test` 作为 peer 依赖，需要项目里已有。

## 配置

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';
import type { AgilelynxOptions } from '@agilelynx/playwright';

export default defineConfig<AgilelynxOptions>({
  workers: 2,
  reporter: [['list'], ['@agilelynx/playwright/reporter']],
  use: {
    agilelynx: { envSpec: './envs/m158-qa.env.json', freshStorage: true },
  },
});
```

测试文件把导入来源换成本包（一次性改动）：

```ts
// tests/*.spec.ts
import { test, expect } from '@agilelynx/playwright';
```

`@playwright/test` 的其余导出（`Page`、`Locator`、`devices`、`defineConfig` 等）也从本包原样再导出。之后切换浏览器内核版本或 Profile，只改 `agilelynx.envSpec` 指向的文件。

### 选项 `use.agilelynx`

| 选项 | 缺省 | 说明 |
|---|---|---|
| `envSpec` | 必填 | Env Spec 文件路径，相对 Playwright 配置文件所在目录 |
| `fallback` | `'error'` | `'playwright'`：应用或内核不可用时退回 Playwright 自带 Chromium，见 [fallback](#fallback) |
| `freshStorage` | `false` | 每个测试前把该 Profile 的存储恢复到基线，见 [freshStorage](#freshstorage) |
| `headless` | `false` | 传给应用启动 Profile；缺省有窗口。fallback 模式下未设置时沿用 Playwright 的 `headless` |
| `trace` | `'retain-on-failure'` | `'on'` / `'off'` / `'retain-on-failure'`，见 [Tracing](#tracing) |
| `appDataDir` | 按系统 | 应用数据目录（发现文件所在处）。缺省读环境变量 `AGILELYNX_APP_DATA_DIR`，再缺省取系统默认：`~/Library/Application Support/dev.agilelynx.desktop`（macOS）、`%APPDATA%\dev.agilelynx.desktop`（Windows） |

环境变量：

- `AGILELYNX_ENV`：覆盖 `envSpec`（CI 矩阵里切换环境用）。
- `AGILELYNX_APP_DATA_DIR`：应用数据目录；选项 `appDataDir` 优先于它。

相对路径的基准：

- `envSpec` 与 `AGILELYNX_ENV`：相对配置文件所在目录；
- 命令行 `--env`：相对当前工作目录。

命令行（`baseline save`、`doctor`）不读 `use.agilelynx.appDataDir`，只认环境变量 `AGILELYNX_APP_DATA_DIR` 和系统默认目录；应用数据目录不在默认位置时，运行命令行前请设置该环境变量。

## Env Spec

一个 JSON 文件，描述「用哪个浏览器内核大版本、哪些 Profile、什么运行环境」（例如浏览器内核 M158）。个人工作区用版本 `1`。编辑器补全用 `$schema`。下面的 Env Spec 放在 `envs/` 子目录（如 `envs/m158-qa.env.json`），所以路径是 `../node_modules/…`；`$schema` 的路径相对于 Env Spec 文件本身，文件在项目根目录时写 `./node_modules/…`，更深一层再多一个 `../`：

```json
{
  "$schema": "../node_modules/@agilelynx/playwright/schema/env-spec.schema.json",
  "version": 1,
  "name": "m158-qa",
  "kernelMajor": 158,
  "profiles": ["qa-a", "qa-b"],
  "timezoneId": "Asia/Shanghai",
  "locale": "zh-CN",
  "viewport": { "width": 1280, "height": 800 },
  "colorScheme": "light",
  "baseUrl": "https://staging.example.com"
}
```

（包也导出 `@agilelynx/playwright/env-spec.schema.json`，供支持包导出路径的工具引用。）

必填：`version`、`name`（1–64 字）、`kernelMajor`（整数 ≥ 1）、`profiles`（Profile 名数组，不重复）。可选运行层键：`timezoneId`、`locale`、`viewport`、`colorScheme`（`light` / `dark`）、`reducedMotion`（`reduce` / `no-preference`）、`geolocation`（`latitude`、`longitude`、可选 `accuracy`）、`baseUrl`（`http(s)://`）、`permissions`、`offline`、`extraHttpHeaders`。出现其他键会报 `env_spec_invalid`；`userAgent`、`executablePath`、`channel`、`storageState`、`proxy`、`httpCredentials` 会被明确拒绝并说明原因（内核由 `kernelMajor` 决定，存储与代理由应用里的 Profile 决定）。

使用 Agilelynx Profile 时，macOS 由应用在浏览器进程启动时设置 `timezoneId`。Windows 由包通过 CDP 在 `page` fixture 的首次导航前设置，并对新页重放。链接打开的弹窗首段脚本可能先读到宿主时区。应用在两平台均通过 Profile 启动偏好设置 `locale`，作用于 `navigator.language`、`navigator.languages` 和 `Accept-Language`。

团队场景用版本 `2`，填应用给出的 `workspaceId`、`groupId` 和有序的 `profiles: [{ "id": "…" }]`。使用同组 Profile 的小写 UUID，并将 `$schema` 指向同目录分发的 `schema/env-spec-v2.schema.json`，也可使用 `@agilelynx/playwright/env-spec-v2.schema.json` 导出。团队运行需要应用公告 API3 的 `team-workspaces-v1` 能力。API3 下的个人 v1 场景仍按名称选档，固定在连接时获取的个人工作区。

## workers 与 Profile

每个 worker 按 `parallelIndex` 取 `profiles[parallelIndex]` 对应的 Profile，所以 `workers` 必须 ≤ `profiles` 的个数，否则报 `env_spec_invalid`（暂不排队）。Profile 必须已在应用「档案」页建好，且浏览器内核大版本与 `kernelMajor` 一致。

### 个人运行存档保护

在支持 `checkpoint-run-v1` 的个人 App 工作区中，使用包的 fixture 和 reporter，可为单次命令明确授权完整 Profile 的运行前保护。

```sh
AGILELYNX_CHECKPOINT_RUN='{"kind":"protected","authorization":"fullProfile"}' npx playwright test
```

用 `starts` 数组指定起点，每项由 `profile`（Env Spec 中的档案名）和 `start` 组成。命名起点使用 `{"kind":"named","name":"Staging"}`，报告复跑可使用 `{"kind":"generation","generationId":"原运行报告中的代 ID"}`。未指定的档案从当前状态开始准备。

可用 `"interaction":"desktop"` 替换 `"authorization":"fullProfile"`，由支持 `desktop-v1` 的 App 提示本次授权。准备失败、拒绝或关闭提示时，本次运行保持零启动。另选普通继续时执行新命令，传入 `{"kind":"ordinary","confirmation":"continueWithoutProtection","after":"protection"}`。原尝试指定了起点时，`after` 写 `namedStart`。

## 持久 Profile 的语义

Profile 是应用里持久的档案，包通过 CDP 连到它的默认 context：

- `context` fixture 在同一个 worker 内共享，不会为每个测试新建或关闭；
- `browser` fixture 不可用，使用会抛 `browser_unavailable`，请改用 `context` / `page`；
- 每个测试的 `page` 是新开的，测试结束即关闭（含测试里弹出的页面）；默认 context 的初始页保持不动；
- Env Spec 的 `baseUrl` 只作用于 `page.goto` 的相对地址，不作用于 `toHaveURL` / `waitForURL`。这与 Playwright 原生的 `baseURL` 不同：原生的只在 fallback 模式下由 Playwright 套用。

## freshStorage

`freshStorage: true` 时，每个测试开始前把 Profile 的存储恢复到基线：

- 清除：全部 cookie；以及下列三类站点的 localStorage、sessionStorage、IndexedDB、Cache Storage、Service Worker（取并集）：
  - 基线里的站点；
  - 上次恢复以来主框架导航到过的每个 http(s) 站点，包括弹出页和已经关闭的页面；
  - 仍然打开着的页面所在站点；
  只存在于跨站 iframe 里的存储不被追踪，不会被清除；
- 恢复：基线里的 cookie 与各站点的 localStorage。sessionStorage 与 IndexedDB 不属于基线，清空即可；
- 只对使用 `context` / `page` 的测试生效；
- 恢复期间会短暂出现一个临时标签页（不访问被测站点），随后关闭；
- 基线（应用里显示为该 Profile 的「登录态」）在 worker 启动时取一次，只放内存，不写盘；
- fallback 模式下是空操作（每个测试本来就是全新 context）；
- 没有基线时报 `baseline_missing`，提示里带完整的保存命令。

保存基线：先用 `npx agilelynx baseline save --env <文件> --profile <名或 UUID>` 启动有窗口的 Profile，在窗口里准备好登录态后回到终端按回车，包采集当前存储并交给应用。个人用名称，团队用 UUID。详见 [命令行](#命令行)。

性能：每个测试多出一次恢复，实测约为（本机为 Apple M4 Pro，CI 为 GitHub 托管机）

| 环境 | 每个测试 |
|---|---|
| macOS 本机 | 约 70–80 ms |
| CI ubuntu | 约 300 ms |
| CI windows | 约 650 ms |

## Tracing

`agilelynx.trace` 控制每个测试的 tracing：`'retain-on-failure'`（缺省）只在失败时保留 `trace.zip`，`'on'` 总是保留，`'off'` 关闭。保留的 trace 会作为附件挂到测试，失败时终端打印 `npx playwright show-trace <路径>`。失败的测试还会附上失败截图。

如果你设了 Playwright 原生的 `use.trace`（非 `'off'`），则由 Playwright 原生 tracing 记录，`agilelynx.trace` 让位，并警告一次：

```
[agilelynx] 检测到 use.trace：由 Playwright 原生 tracing 记录，agilelynx.trace 不生效
```

## reporter

在 `reporter` 里加上 `'@agilelynx/playwright/reporter'`。它会：

- 测试开始时向应用登记本次运行，显示在「测试报告」页（project、Env Spec、workers、Playwright 与包的版本）；
- 每个用例结束记录一条结果，每 50 条或 2 秒批量发送；
- 每个 project 首个用例后补报实际的内核构建号与 Chromium 版本；
- 运行结束时补报结果汇总，最多等待 5 秒。

登记只针对配置了 `use.agilelynx` 的 project。应用不可用或登记失败时，只打印一条警告（`[agilelynx] 未登记本次运行：…`），**绝不改变测试的退出码**。

团队报告按工作区、项目组登记，使用实际启动返回的 Profile usage 标识关联用例。经应用批准的附件路径交给本地应用登记，应用负责文件确认与后续同步。团队信号只携带附件声明。

## 命令行

```
npx agilelynx baseline save --env <文件> --profile <名或 UUID> [--no-wait]
npx agilelynx doctor [--env <文件>]
```

- `baseline save`：启动该 Profile（有窗口）、连接、提示在窗口里准备好登录态后按回车、采集存储并保存为该 Profile 的基线、断开并停止。`--no-wait` 不等回车，立即采集。完成后打印站点数与 cookie 数（不打印内容）。Profile 正被手工窗口占用时报 `profile_busy`。
- 团队的 `baseline save` 使用 Profile UUID。采集后先完成本次停止与同步，再由应用按权限和预期基线修订保存。团队 `doctor` 只读核对组运行权限、团队策略、设备资格与团队配额摘要（若应用提供 `/workspaces/{workspaceId}/billing`）。
  - localStorage 的采集范围：打开着的页面所在站点、cookie 所属站点、Env Spec 的 `baseUrl`。其他站点的 localStorage 只有在按回车时该站点有页面开着才会采集。
- `doctor`：逐项自检并打印 ✓ / ✗：发现文件、`apiVersion`、Env Spec（给了 `--env` 时）、Profile 是否存在且内核大版本一致、档案启动资格、内核是否已安装、授权票状态。某项失败时后续依赖它的项显示「跳过」。
  - 档案启动资格来自本地 API2 增量 `GET /profile-access`（`schemaVersion:1`）：显示本库已用/预留数、上限和可创建状态；给了 `--env` 时按档案 ID 检查所列档案的新启动资格。达到创建上限不代表已选档案不能启动。
  - 未知版本、范围、状态、限额种类、无效响应或缺少目标档案资格均按检查失败处理，不当作不限。旧 API2 应用未提供该路由时此项失败、退出 1；普通 worker / 基线启动不预先查询该快照，最低握手版本仍为 2。
  - `device_ineligible` 的明确零上限显示为设备无资格，不退回匿名；`policy_pending` 显示企业档案策略待确定、上限未知，不授不限，也不自行决定企业旧票的启动或新增策略。
  - 这是只读诊断，不启动内核、不取票，也不修改可用集合。快照不保证取票或实际启动成功；没有 `--env` 时不判定具体档案。锁定针对新实例；同模式活实例能否重连由应用的 `start` 判断，包不以诊断快照拦截重连。
- 退出码：`0` 成功，`1` 运行失败（`doctor` 有任何 ✗ 也是 `1`），`2` 用法错误（未知命令、缺参数）。

## fallback

团队 Env Spec v2 禁用 fallback，包括应用未启动和所需内核未安装的情况。

`fallback: 'playwright'` 时，下列情形退回 Playwright 自带 Chromium，套用 Env Spec 的运行层（`timezoneId`、`locale` 等走 Playwright 原生选项），并打印一次 `[agilelynx] 未使用 Agilelynx：浏览器版本与档案未钉住`：

- `app_not_running`：应用没在运行或连不上；
- `kernel_missing`：所需浏览器内核未安装；
- `unsupported_platform`：当前平台没有默认应用数据目录。

以下情形**从不** fallback，会原样报错：授权票问题（`ticket_unavailable`）、`profile_locked`、`device_ineligible`、`entitlement_unavailable`、`entitlement_changed`、`concurrency_limit_reached`、`feature_requires_upgrade`、`team_subscription_required`、`team_lease_quota_exceeded`、`team_storage_quota_exceeded`、`profile_busy`、`app_timeout`、`keychain_timeout` 以及 Profile、Env Spec 的各类错误。未知错误码也不 fallback。它们是需要你处理的状态，不该被静默绕开。

fallback 下没有 Profile，也没有基线：`freshStorage` 为空操作，`browser` fixture 仍不可用，`baseUrl` 由 Playwright 原生 `baseURL` 套用。`headless` 在 `agilelynx.headless` 未设置时沿用 Playwright 的 `headless`（缺省 `true`），因此没有显示器的 CI 也能跑。

## 错误

所有错误都是 `AgilelynxError`，带 `code`、`message` 与 `hint`（下一步）。需要分支时按 `code`（以及 `ticket_unavailable` 的 `reason`）判断，不要解析 `message`。Playwright 只打印 `message` 与堆栈，所以包会另外打印一行 `[agilelynx] <code>：<hint>`。

| `code` | 含义 | 下一步（hint） |
|---|---|---|
| `app_not_running` | 找不到发现文件、端口连不上，或端口上不是 Agilelynx 应用 | 打开 Agilelynx 应用；或设 `fallback: 'playwright'` |
| `app_timeout` | 应用接了连接但在时限内没有响应 | 应用无响应：详情见应用日志 |
| `keychain_timeout` | 应用读取 Profile 密钥超时（多为授权框没人点）。启动的凭据等待上限为 60 秒，首次失败时包会在预算内警告并重试一次。个人基线读取或保存的凭据超时直接报错，从不 fallback | 应用在等系统钥匙串授权：在系统授权框里点「允许」或「始终允许」 |
| `unauthorized` | 应用拒绝了本地 API 鉴权 | 应用已重启？重跑测试 |
| `app_too_old` | 应用的本地 API `apiVersion` 低于 2 | 更新 Agilelynx 应用 |
| `local_scope_changed` | 本地 API3 请求期间应用的账号或工作区作用域已变化 | 确认 Agilelynx 应用中的账号和工作区后重新运行 |
| `team_permission_denied` | 当前账号缺少对应项目组操作权限或附件授权 | 在 Agilelynx 应用中检查项目组权限或附件授权 |
| `team_session_required` | 团队工作区请求缺少有效登录会话 | 在 Agilelynx 应用中重新登录后运行 |
| `team_disabled` | 应用当前未启用团队工作区能力 | 等待 Agilelynx 应用启用团队工作区能力 |
| `team_profile_busy` | 团队 Profile 正被其他会话或成员占用 | 在 Agilelynx 应用中查看当前使用状态，待 Profile 释放后重试 |
| `team_instance_changed` | 团队 Profile 当前运行实例已变更 | 在 Agilelynx 应用中查看当前实例；重新运行前确认旧实例已收尾 |
| `team_sync_unavailable` | 团队同步状态不可用，无法确认最新状态 | 在 Agilelynx 应用中检查团队同步状态 |
| `env_spec_invalid` | Env Spec 读不了或不合格；`workers` 超过 `profiles` 个数；没配置 `envSpec` 也没设 `AGILELYNX_ENV` | 检查 Env Spec 文件内容，参考 schema（出错的键会在提示里点名） |
| `profile_not_found` | 应用里没有 Env Spec 指定名字的 Profile | 在 Agilelynx 应用「档案」页新建或修改 Profile |
| `profile_kernel_mismatch` | Profile 的浏览器内核大版本与 `kernelMajor` 不一致 | 在 Agilelynx 应用「档案」页新建或修改 Profile |
| `kernel_missing` | 所需浏览器内核未安装 | 在 Agilelynx 应用「测试场景」页的「浏览器版本」标签安装浏览器内核 M`<major>` |
| `kernel_mismatch` | 连上的浏览器内核实际大版本与 `kernelMajor` 不一致，拒绝运行 | 检查 Profile 使用的浏览器内核大版本 |
| `profile_busy` | 该 Profile 正被手工窗口占用 | 关掉该 Profile 的手工窗口 |
| `profile_locked` | 档案不在可用集合或运行/启动占位已满，拒绝新启动 | 此档案暂不可新启动：在 Agilelynx 应用中检查可用档案与订阅状态 |
| `device_ineligible` | 当前设备无档案启动资格，区别于本库档案选择或数量锁 | 当前设备不具备档案启动资格：在 Agilelynx 应用中检查设备与订阅状态 |
| `entitlement_unavailable` | 当前档案权益不可确认 | 无法确认档案权益：在 Agilelynx 应用中检查并刷新账号状态后重试 |
| `entitlement_changed` | 启动期间权益代次已变化 | 档案权益已变化：刷新应用中的档案启动资格后重新运行 |
| `concurrency_limit_reached` | 本机自动化并发实例达到套餐上限（Free 1 / Personal 10） | 本机自动化并发实例已达套餐上限：先停止空闲实例或在 Agilelynx 应用中升级方案 |
| `feature_requires_upgrade` | 请求了当前档位未包含的能力（如运行前自动存档保护、明文失败包导出） | 此功能需要个人版（Personal）订阅：请在 Agilelynx 应用「账号与授权」中升级 |
| `team_subscription_required` | 团队工作区未订阅、已进入 30 天只读宽限或审核锁定 | 需要有效的团队订阅：请在 Agilelynx 应用中续费或联系团队所有者 |
| `team_lease_quota_exceeded` | 团队工作区并发活跃租约达到上限（Team 25 默认 5） | 团队并发活跃租约已达上限：释放闲置档案后重试 |
| `team_storage_quota_exceeded` | 报告与 Trace 附件云空间已满（Team 25 默认 10 GiB，不阻塞档案状态同步） | 团队报告附件云空间已满（不影响档案状态同步）：清理旧附件或联系团队所有者 |
| `baseline_missing` | `freshStorage` 需要基线但 Profile 还没有 | 运行提示里给出的 `npx agilelynx baseline save --env … --profile …` |
| `ticket_unavailable` | 授权票不可用，`reason` 说明原因（下表） | 按 `reason` |
| `browser_unavailable` | 使用了 `browser` fixture | 在测试参数里改用 `context` 或 `page` |
| `unsupported_platform` | 当前平台没有默认应用数据目录 | 设置 `AGILELYNX_APP_DATA_DIR` 或选项 `appDataDir` 指向应用数据目录 |
| `internal` | 包或应用的异常状态（无法解析的应用响应、CDP 默认 context 数不是 1、Profile 启动后 CDP 仍未就绪等） | 详情见应用日志 |
| `interrupted` | `baseline save` 等待回车时被 Ctrl+C 中断（仅命令行） | 重新运行 baseline save |
| `stdin_closed` | `baseline save` 等回车时标准输入已关闭（仅命令行） | 交互终端里运行，或加 `--no-wait` 立即采集 |

应用返回的其他错误码原样透传，`hint` 为「详情见应用日志」。其中个人运行存档保护错误码（`checkpoint_unavailable`、`checkpoint_run_authorization`、`checkpoint_run_profiles`、`checkpoint_run_conflict`、`checkpoint_run_required`、`checkpoint_generation_changed`、`checkpoint_run_cancelled`、`checkpoint_run_dismissed`、`checkpoint_run_desktop_unavailable`）均透传应用消息，默认 `hint` 为「详情见应用日志」。

上述四个档案权益错误在 worker 启动与 `baseline save` 中均直接报错，不自动重试、不改用 Playwright；本地 HTTP 401 仍只表示 Bearer 鉴权失败。

这四种错误的应用响应仅含 `error.code/message`，不带 `reason`、设备数或 `retryAfter`；`ticket_unavailable` 仍保留原字段，409 / `reason: unauthorized` 是账号会话问题，不走本地 Bearer 恢复。`policy_pending` 是资格 state，不是 reason。已收到新启动拒绝时不自动 stop、删档或换档；请求超时不能证明应用未执行或已清理，仍按原失败与清理边界处理。

已有自动化端点复核失败也可能返回既有 `kernel_timeout`，此时应用保留仍存活的实例与占位；新启动就绪超时则清理该次进程，不能仅凭此 code 判断实例已停止。复核期间进程退出可返回 `kernel_crashed`。这类旧端点失败不触发包自动 stop、重试或 fallback；先在应用中查看状态，需要停止时显式操作，之后的新进程仍重新检查资格。

`ticket_unavailable` 的 `reason`：

| `reason` | 下一步 |
|---|---|
| `registration_required` | 打开 Agilelynx 应用侧栏底部的账号注册以继续 |
| `unauthorized` | 打开 Agilelynx 应用侧栏底部的账号重新登录 |
| `payment_required` | 账号设备数已满：在 Agilelynx 应用侧栏底部的账号里移除一台设备 |
| `rate_limited` / `service_unavailable` | 稍后重试；应用给出等待时间时显示「N 秒后重试」 |
| `generation_retired` | 请升级浏览器内核（最低构建 `<build>`）：在 Agilelynx 应用「测试场景」页的「浏览器版本」标签重新安装该大版本（重新安装即装上该大版本的最新构建；应用未给出构建号时省略括号） |
| `ticket_file_expired` | 向管理员索取新票文件并在 Agilelynx 应用侧栏底部的账号里导入 |

## 开发

仓库维护从 [AGENTS.md](AGENTS.md) 开始；设计、契约来源与发布边界均由该入口指向本仓文档。

```sh
npm run build        # tsc，产物在 dist/
npm test             # 单元测试（Vitest）
npm run test:e2e     # 集成测试（Playwright，使用假本地 API）
npm run lint:words   # 措辞守卫（src、README.md、CHANGELOG.md、schema）与品牌名守卫（docs/、README.md）
```

发布前 `prepack` 会自动构建。

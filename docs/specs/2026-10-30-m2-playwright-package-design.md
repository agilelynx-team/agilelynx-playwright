> 本仓为准；来源：agilelynx-app 同名文件（03b69ea）。
# M2 · `@agilelynx/playwright` 包 — 设计

> 2026-10-30。依据：PLAN.md v3.1 §6 M2、T5 / T6 / T13 / T18 / T19、§4.1 / §4.5；`demo/`（M0 原型 + M1a 应用模式，`demo/README.md` 实测表）；`docs/cross-repo/local-api-shape.md`（本包的接口来源；M2 改为 v1，见应用 spec §7）。
> 姊妹篇：`2026-10-30-m2-app-design.md`。
> 去处：本文先放应用仓；`agilelynx-playwright` 仓开工时整篇迁过去并以那边为准，本仓留一行指针。文中不出现任何一台机器上的路径。
> 状态：草案；§10 的 owner 问题已定（2026-10-30），待 owner 过目全文后开 plan。标记同应用 spec（[PLAN] / [本文] / [builder] / Q-x = owner 决定，见 §10）。

## 0. 为什么、做到什么算完

`demo/` 证明了 fixture 能接上应用交出的 CDP 端点跑测试，但它是原型：直接拉内核的 M0 路径还在、Env Spec 还是目录形态、没有 reporter、没有基线、没有发布。M2 把它变成用户 `npm i -D @agilelynx/playwright` 就能用的开源包。

**完成判据**：

1. 公开示例仓只改 `playwright.config.ts` 一处（换 Env Spec 文件路径）即可在两个大版本 × 两个身份下跑完。
2. `workers=2`：两个 worker 各用一个 Profile、两个独立内核进程，共用一张票（票在应用侧，包无感知）。
3. 断网：票在 TTL 内可跑完整套测试（包本身不访问外网）。
4. reporter 在应用里留下运行记录（应用 spec 判据 5）；应用没开时 reporter 只警告，不让测试失败。
5. `freshStorage: true` 每个测试前回到基线（应用 spec 判据 6）。
6. 没装 / 没开应用：默认报错并给出可操作的提示；`fallback: 'playwright'` 退回 Playwright 自带 Chromium 并打警告（T19）。
7. npm 发布 `0.x`，仓转公开，MIT（T13）。

## 1. 目标、非目标、反目标

**目标**：fixtures（`test` / `expect`）、reporter、`agilelynx` CLI（`baseline save`、`doctor`）、Env Spec 读取与校验、REST 客户端、类型与 JSON Schema 发布。

**非目标**：直接拉起内核（M0 路径删除：没有信封与票，Agilelynx 版内核本来就起不来）；失败包（M3）；在包里做任何票、信封、凭据处理；支持 Playwright 以外的运行器；支持非 Chromium 的 `browserName`。

**反目标**：
- 包里出现信封、票、`os_crypt_key`、代理凭据、会话令牌的处理代码或日志。本地 API 令牌只在内存里用，⛔ 打印、写文件、写进 trace / 附件。
- 包访问除 `127.0.0.1` 本地 API 与被测站点以外的网络。
- 测试代码因为用了本包而需要改写（除了 `import` 来源，见 §2.1）。
- 文案、README、错误信息出现禁用措辞或指纹字段。

## 2. 用户面

### 2.1 安装与配置 [本文]

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';
import type { AgilelynxOptions } from '@agilelynx/playwright';

export default defineConfig<AgilelynxOptions>({
  workers: 2,
  reporter: [['list'], ['@agilelynx/playwright/reporter']],
  use: {
    agilelynx: { envSpec: './envs/m152-qa.env.json', freshStorage: true },
  },
});
```

```ts
// tests/*.spec.ts
import { test, expect } from '@agilelynx/playwright';
```

判据 1 的「只改一处」= 改 `agilelynx.envSpec`。测试文件的 `import` 从 `@playwright/test` 换成本包是**一次性接入成本**，不算在「切换版本 / 身份」里。（Q-E 已定，见 §10；Playwright 不支持在 config 里声明 `connectOverCDP`，零改测试文件不做。）

### 2.2 选项 `agilelynx`

| 选项 | 缺省 | 说明 |
|---|---|---|
| `envSpec` | 必填 | Env Spec 文件路径（相对 config 所在目录） |
| `fallback` | `'error'` | `'playwright'` = 应用不可用时退回 Playwright 自带 Chromium（T19），套用 Env Spec 的运行层，警告一次 |
| `freshStorage` | `false` | 每个测试前恢复该 Profile 的基线（T18）；无基线 → 报错 `baseline_missing` 并给出保存命令 |
| `headless` | `false` | 传给 `start`；产品主场景是有窗口的本地内循环 |
| `trace` | `'retain-on-failure'` | `'on'` / `'off'` / `'retain-on-failure'`；用户若设了 Playwright 原生 `use.trace`，以本项为准并警告一次 [本文：connectOverCDP 的默认 context 上原生 trace 选项不生效，demo 已实测须手动 `tracing.start/stop`] |
| `appDataDir` | 按系统 | 发现文件所在目录的覆盖；也读环境变量 `AGILELYNX_APP_DATA_DIR`（测试与多实例用） |

环境变量 `AGILELYNX_ENV` 覆盖 `envSpec`（CI 矩阵用）。

### 2.3 Env Spec

格式 v1 见应用 spec §3.1；包内发布 `@agilelynx/playwright/env-spec.schema.json` 供编辑器补全（`$schema`）。包与应用对同一组向量校验结果一致（应用 spec §10）。

## 3. 运行时流程

### 3.1 发现与握手 [PLAN + 本文]

1. 读 `{appDataDir}/api_port` 与 `api_token`（每个 worker 进程读一次；应用重启后端口与令牌会变，读失败或 401 时重读一次再判失败）。
2. `GET /status`：校验 `apiVersion`。本包 `0.x` 要求 `apiVersion ≥ 2`（应用 spec §7.1 的状态码变更）；低于 → 报「Agilelynx 应用版本过旧，请更新」。
3. 读 Env Spec → 校验（schema）→ `GET /profiles` 检查：`profiles[parallelIndex]` 存在、`kernelMajor` 一致（⛔ 不用 `workerIndex`：worker 失败重启后它会递增，越过 `profiles.length`）；`workers` > `profiles.length` → 报错（MVP 不排队，PLAN §4.5）。

### 3.2 每个 worker [PLAN §4.5，落实]

1. `POST /profiles/{id}/start`，体 `{ headless, runtime: { timezoneId, locale } }`（进程级层，T5）。
2. 错误按 `code` 分支（§4）；`cdpReady:false` 防御分支：`stop` 后再 `start` 一次。
3. `chromium.connectOverCDP(cdpEndpoint)` → 取唯一默认 context（不是恰一个 → 报错，不猜）。
4. UA 自检含 `Chrome/<kernelMajor>.`，否则断开并报错。
5. context 级：`offline`、`extraHTTPHeaders`、`grantPermissions`。
6. 页级：`context.on('page')` 对每个新页重放一次（WeakMap 记忆，防重复）：`setViewportSize`、`emulateMedia`（colorScheme / reducedMotion）、CDP `Emulation.setGeolocationOverride`、`Emulation.setLocaleOverride`、`Emulation.setTimezoneOverride`（兜底）。`page` fixture 在交给测试前 await 一次重放，保证首个导航已生效；`baseUrl` 包装 `goto`。
7. reporter 需要的元信息（`kernelBuild`、`chromiumVersion`、Profile 名）经 `testInfo.attach`（名为 `agilelynx-meta` 的小 JSON）传给 reporter；不含任何秘密。
8. worker 结束：`browser.close()`（只断开 CDP）→ `POST stop`。进程被杀时应用侧实例保留，下次 `start` 由应用处理（M1a 行为）。

### 3.3 每个测试 [PLAN + 本文]

- **持久身份**：同一 worker 内所有测试共用这个默认 context；`context` fixture 不新建、不关闭。
- `freshStorage`：§5。
- tracing：每个测试 `tracing.start` / `stop`，按 `trace` 选项保留 `trace.zip` 并 `attach`；失败时打印 `npx playwright show-trace <path>`（demo 行为）。
- 失败截图：页未关时截图并 `attach`。
- `page` fixture 每个测试新开页、结束关闭；默认 context 的初始页保持不动（关掉它会让某些内核版本结束 context）。
- `browser` fixture：抛错说明「身份是持久 context，请用 `context` / `page`」（demo 行为）。

### 3.4 fallback（T19）

应用不可用（发现文件不在 / 连接拒绝 / `kernel_missing`）且 `fallback: 'playwright'`：`chromium.launch()` + `newContext(运行层选项)`，`timezoneId` / `locale` 走 Playwright 原生选项；警告一次「未使用 Agilelynx：版本与身份未钉住」；reporter 记 `mode: fallback`。票、付费相关错误**不** fallback（那是用户需要处理的状态，不该静默绕开）。

## 4. 错误

所有错误抛 `AgilelynxError`（`code`、`message`、`hint`），`message` 取应用返回的中文 `message`，`hint` 由包按 `code` 给出下一步。按 `code`（及 `reason`）分支，⛔ 不解析 `message`。

| 情形 | `code` | hint |
|---|---|---|
| 发现文件不在 / 连不上 | `app_not_running` | 打开 Agilelynx 应用；或设 `fallback: 'playwright'` |
| 401（本地） | `unauthorized` | 重读一次仍失败 → 「应用已重启？重跑测试」 |
| `apiVersion` 过低 | `app_too_old` | 更新应用 |
| Env Spec 不过校验 | `env_spec_invalid` | 指向键名与正确位置（文案与应用同源向量） |
| Profile 不存在 / 大版本不符 | `profile_not_found` / `profile_kernel_mismatch` | 在应用里建 / 改 Profile |
| `kernel_missing` | 同 | 在应用内核页下载 `M<major>` |
| `ticket_unavailable` | 同，带 `reason` | 按 reason：去应用账号页注册 / 登录 / 移除设备；`rate_limited` / `service_unavailable` 显示 `retryAfter`；`generation_retired` 显示需升级的内核构建号；`ticket_file_expired` 找管理员 |
| `profile_busy` | 同 | 关掉该 Profile 的手工窗口 |
| `baseline_missing` | 同 | `npx agilelynx baseline save --env … --profile …` |
| 其他 | 透传 | 「详情见应用日志」 |

## 5. 基线（T18）

### 5.1 保存：`npx agilelynx baseline save --env <file> --profile <name>`

`start`（有窗口）→ connect → 提示「在窗口里准备好登录态后按回车」→ `context.storageState()` → `PUT /profiles/{id}/baseline` → 断开 → `stop`；`--no-wait` 立即采集。必须从活着的会话采集：会话 cookie 在内核退出时被丢弃（应用 spec §5.2）。成功打印 origin 数与 cookie 数，⛔ 打印值。`profile_busy` 时提示先关手工窗口。

### 5.2 恢复（`freshStorage: true`，每个测试前）[本文 + 计划期 spike]

1. worker 启动时 `GET` 一次基线并缓存在内存（不落盘）。
2. 每个测试前：`clearCookies()` → 清掉当前已打开页所在 origin 与基线 origin 的 storage（CDP `Storage.clearDataForOrigin`，类型 `local_storage,session_storage,indexeddb,cache_storage,service_workers`）→ `addCookies(基线 cookies)` → 对每个基线 origin 写回 localStorage。
3. 写 localStorage 的方式与「清哪些 origin」的完整性在 plan 第一步用 spike 定（候选：临时页 `goto(origin)` + `evaluate`；或 CDP `DOMStorage.setDOMStorageItem`，免导航）。spike 必测：同一 worker 连续 50 个测试的耗时、跨 origin 残留、`target=_blank` popup 后的残留。
4. 恢复只动存储，不重启内核；进程级 / context 级 / 页级运行层不受影响。

### 5.3 不做

IndexedDB 内容的基线（`storageState` 本身不含；清空即可）；sessionStorage 基线。

## 6. reporter

- `onBegin`：按 `config.projects` 逐个解析各自的 `agilelynx.envSpec`（含 `AGILELYNX_ENV` 覆盖）→ `POST /runs`（`projects[]`：project 名、Env Spec 路径与校验后内容、`kernelMajor`、Profile 名、`mode`；`workers`、Playwright 与本包版本）→ 拿 `runId`。应用不在线 → 一行警告，后续全部 no-op；422 `env_spec_invalid` → 警告里带出校验错误（fixtures 也会因同一错误失败，不会静默）。
- `onTestEnd`：组装信号（应用 spec §4.1 字段），`seq` 自增，内存攒批；每 50 条或每 2 s 发一次 `POST /runs/{id}/signals`；每个 project 首个 `agilelynx-meta` 附件到达时 `PATCH` 补该 project 的 `kernelBuild` / `chromiumVersion`。信号里的 worker 字段是 `parallelIndex`。
- `onEnd`：冲刷剩余信号 → `PATCH` 状态、计数、`endedAt`。总等待上限 5 s，超时放弃并警告；⛔ 不改变 Playwright 的退出码。
- `console_errors` / `failed_requests` 计数由 fixture 在测试期间挂监听统计，经 `agilelynx-meta` 带给 reporter。
- `error_message` 取 `testResult.error.message` 前 4 KB；附件只传路径不传内容。
- fallback 模式下仍登记（标 `mode: fallback`）——前提是应用在线但内核缺失；应用不在线就没有登记。

## 7. CLI

`npx agilelynx <cmd>`：

- `baseline save --env <file> --profile <name>`（§5.1）。
- `doctor`：发现文件、`apiVersion`、Env Spec 校验、Profile 与大版本、内核是否已装、`GET /license` 的票状态与 `renewAfter`，逐行打勾 / 打叉。不启动内核。

## 8. 工程

- 仓：`agilelynx-playwright`，MIT，M2 发布时转公开（T13）。
- 产物：ESM + 类型声明；`exports`：`.`（fixtures 与类型）、`./reporter`、`./env-spec.schema.json`；`bin`: `agilelynx`。
- `peerDependencies`: `@playwright/test` `>=1.5x <2`（下限取 plan 时实测通过的最低版本，[builder]）；Node 版本跟 Playwright 下限。运行时依赖尽量为零（schema 校验手写或用一个小依赖，[builder]）。
- 测试：单元（Env Spec 向量、错误映射、reporter 攒批与超时）；集成用**假本地 API**（Node 起一个 HTTP 服务模拟本文用到的路由与错误）+ Playwright 自带 Chromium 起 `--remote-debugging-port` 充当 `cdpEndpoint`，覆盖 §3–§6 全流程。真内核 + 真应用的验收放在应用仓（`demo/` 改为依赖本包的示例，即判据 1 的示例仓雏形）。
- 版本：`0.x` 期间每个 minor 写明要求的最低 `apiVersion`；`local-api-shape.md` 的 `apiVersion` 变了，包同时发版。
- 发布：npm provenance；`CHANGELOG.md`；README 只讲用法，⛔ 禁用措辞守卫同样跑在本仓 CI。

## 9. 从 demo 迁移

- 删：M0 直接启动路径、`kernels.json`、Env Spec 目录形态。
- 留并迁入：REST 客户端、页级重放（WeakMap 记忆）、`baseURL` 包装、trace / 截图逻辑、UA 自检。
- `demo/` 在本包首个版本发布后迁出为公开示例仓 `agilelynx-playwright-example`（Q-F），依赖已发布的本包；本仓 `demo/` 的 README 实测表保留到迁出完成。

## 10. owner 决定（owner 2026-10-30 按 spec 建议定）

- **Q-E 测试文件的 `import`**：接受「接入时把 `import` 从 `@playwright/test` 换成本包一次」作为接入成本；之后切换版本 / 身份只改 config 一处（§2.1）。
- **Q-F 公开示例仓**：独立仓 `agilelynx-playwright-example`，由 `demo/` 迁出，依赖已发布的本包。

## 11. 估算

约 1.5 人周：fixtures 迁移与清理 0.4、基线保存 / 恢复（含 spike）0.4、reporter 0.3、CLI 0.1、假 API 集成测试与发布 0.3。

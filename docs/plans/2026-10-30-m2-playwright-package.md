> 本仓为准；来源：agilelynx-app 同名文件（03b69ea）。
# `@agilelynx/playwright` M2 Implementation Plan

> **阅读范围：** 当前工作为 [Task 10](#task-10-文档消费者示例对真应用验收与发布准备)，检查结果与缺口见[候选证据](../cross-repo/2026-11-17-m2-readiness.md)。Task 1–9 主要实现已在，原步骤按需追溯，旧未勾选框不授权重做；稳定规则见 [AGENTS.md](../../AGENTS.md)。

**Goal:** 在 `agilelynx-playwright` 仓交付 `@agilelynx/playwright`：fixtures、reporter、`agilelynx` CLI、Env Spec 校验，接 Agilelynx 应用本地 REST v1（`apiVersion` 2）。M2 只做到“随时可发”；上 npm 与转公开归 0.1.0 联合发布日。

**Architecture:** 纯 TypeScript、ESM。分四层：`env-spec`（读 / 校验，向量与应用共用）→ `client`（发现、握手、REST、错误）→ `session`（每 worker：start → connectOverCDP → 运行层 → 基线恢复 → 收尾）→ 入口（`fixtures`、`reporter`、`cli`）。测试用假本地 API（Node HTTP）+ Playwright 自带 Chromium 开 `--remote-debugging-port` 充当应用交出的 CDP 端点，不依赖应用与真内核。

**Tech Stack:** 当前已采用 Node `>=20.19`、TypeScript 5（`module: nodenext`）、`@playwright/test` peer `>=1.64.0 <2`、Vitest（单元）、Playwright（集成）、`tsc` 构建；运行时依赖为零。精确声明见 [package.json](../../package.json)。

**Spec:** 本仓 [M2 包设计](../specs/2026-10-30-m2-playwright-package-design.md)（最初由 owner 2026-10-30 认可）；接口来源 = `agilelynx-app` 的 `docs/cross-repo/local-api-shape.md` v1 与 `docs/cross-repo/env-spec.schema.json`；Env Spec 语义和定义权条件 = app `docs/superpowers/specs/2026-10-30-m2-app-design.md` §3.1。包仓转公开后才迁定义权；当前分发副本不代表条件已满足。

**验证边界：** Task 1–9 使用假 API；Task 10 另需真应用与内核证据，单测、版本元数据或历史摘要不能替代。发布状态见候选证据。

## Global Constraints

- 包名 `@agilelynx/playwright`，MIT，仓 `agilelynx-playwright`；M2 只到“随时可发”，上 npm 与仓转公开归 0.1.0 联合发布日；产品名写 `Agilelynx`。
- ⛔ 处理信封、票、`os_crypt_key`、代理凭据、会话令牌；本地 API 令牌只在内存，⛔ 打印、写文件、进 trace / 附件 / 错误信息。
- ⛔ 访问 `127.0.0.1` 本地 API 与被测站点以外的网络；⛔ 遥测。
- 文案、README、错误信息不出现禁用措辞（与应用仓 `tests/fixtures/banned-words.txt` 同表，Task 1 复制并加守卫）；⛔ 出现指纹类键名的解释性文案。
- 发现文件：`{appDataDir}/api_port`、`api_token`；`appDataDir` 缺省 mac `~/Library/Application Support/dev.agilelynx.desktop`，Windows `%APPDATA%\dev.agilelynx.desktop`，其他平台报 `unsupported_platform`；覆盖顺序：选项 `appDataDir` > 环境变量 `AGILELYNX_APP_DATA_DIR` > 缺省。
- 要求 `apiVersion >= 2`。
- Profile 按 `testInfo.parallelIndex` / `workerInfo.parallelIndex` 取，⛔ 用 `workerIndex`。
- reporter：每 50 条或每 2000 ms 冲刷信号；`onEnd` 总等待 ≤ 5000 ms；⛔ 改变 Playwright 退出码。
- `error_message` 截断 4096 字节（UTF-8 字符边界）。
- 仓内文档 ⛔ 本机路径（含上面的缺省目录只以 `~` / `%APPDATA%` 形式出现）。

## Review Focus

1. **应用在测试跑到一半时重启**（端口与令牌变了）：已连上的 worker 不受影响；下一次 REST 调用遇到连接拒绝或 401 时重读发现文件重试一次——测试在 Task 3。
2. **`workers` 大于 Env Spec 的 `profiles` 数，或某 worker 崩溃后重启**：前者在第一个越界的 worker 报 `env_spec_invalid` 并指明需要的数量；后者重启的 worker 拿回同一个 `parallelIndex` 的 Profile，不越界——测试在 Task 5。
3. **测试里用 `target=_blank` 打开 popup**：popup 也拿到页级运行层（viewport、媒体、地理位置），且重放不重复执行（只一次）——测试在 Task 5。
4. **应用没开但配置了 reporter**：测试照常跑完，只多一行警告，退出码与不装 reporter 时一致——测试在 Task 8。
5. **`freshStorage` 下测试在另一个 origin 写了 localStorage 并开过 popup**：下个测试开始时这些都被清掉、基线内容在——测试在 Task 7。

---

## 文件结构

```
package.json  tsconfig.json  vitest.config.ts  playwright.config.ts（仅本仓集成测试用）
LICENSE  README.md  CHANGELOG.md
docs/specs/2026-10-30-m2-playwright-package-design.md   （迁入）
docs/plans/2026-10-30-m2-playwright-package.md          （迁入）
schema/env-spec.schema.json                             （自应用仓复制；一致性见 Task 2）
src/
  index.ts           导出 test、expect、类型、AgilelynxError
  env-spec.ts        loadEnvSpec、validateEnvSpec
  discovery.ts       appDataDir 解析、读发现文件
  client.ts          AppClient（REST）、握手
  errors.ts          AgilelynxError、hint 表
  session.ts         openWorkerSession / closeWorkerSession
  layers.ts          context 级、页级运行层与重放
  storage.ts         基线恢复
  fallback.ts        fallback 会话
  meta.ts            agilelynx-meta 附件、控制台 / 请求计数
  reporter.ts        默认导出 Reporter 类
  cli.ts             agilelynx 命令
test/
  vectors/env-spec-vectors.json   （自应用仓复制）
  fake-app.ts        假本地 API（记录请求、可注入错误、可「重启」换端口令牌）
  unit/*.test.ts
  e2e/*.spec.ts      Playwright 集成（假 API + 自带 Chromium 的 CDP 端点）
scripts/check-banned-words.mjs
.github/workflows/ci.yml
```

---

### Task 1: 仓骨架、CI、禁用措辞守卫、迁入文档

**Files:**
- Create: `package.json`、`tsconfig.json`、`vitest.config.ts`、`LICENSE`（MIT，著作权人 Agilelynx）、`README.md`（占位：一句话 + 「M2 开发中」）、`CHANGELOG.md`、`scripts/check-banned-words.mjs`、`scripts/banned-words.txt`（自应用仓复制）、`.github/workflows/ci.yml`、`docs/specs/…`、`docs/plans/…`、`.gitignore`

**Interfaces:**
- Produces: `package.json`：`"type": "module"`、`exports`：`"."` → `dist/index.js`（+ types）、`"./reporter"` → `dist/reporter.js`、`"./env-spec.schema.json"` → `schema/env-spec.schema.json`；`"bin": { "agilelynx": "dist/cli.js" }`；`peerDependencies: { "@playwright/test": ">=1.64.0 <2" }`；`engines.node: ">=20"`；scripts：`build`、`test`（vitest）、`test:e2e`（playwright test）、`lint:words`（`node scripts/check-banned-words.mjs`）。
- CI：ubuntu + macos + windows；`npm ci`、`build`、`test`、`test:e2e`（装 Chromium）、`lint:words`。
- 迁入（历史步骤）：包 spec 与本 plan 已在本仓 `docs/`，以本仓为维护来源；2026-11-10 已将 app 副本中的有效后继决定并入，见[接收表](../cross-repo/codex-migration-result.md#app-全文副本接收表)。app 仅在取得接收回执后将原全文改为来源指针，由 app 会话执行。

- [ ] **Step 1: 写失败测试** `scripts/check-banned-words.mjs` 自测：对植入 `stealth mode` 的临时字符串返回命中；扫描 `src/`、`README.md`、`schema/`。
- [ ] **Step 2: 运行** `npm run lint:words` → 有输出且退出 0（无命中）；植入测试 → 退出 1。
- [ ] **Step 3: 实现** 其余骨架；`npm run build` 产出空 `dist/index.js`。
- [ ] **Step 4: 运行** `npm ci && npm run build && npm test`（0 测试也通过）→ 绿；推送后 CI 绿。
- [ ] **Step 5: Commit** `chore: package skeleton, CI, banned-words guard, docs`

---

### Task 2: Env Spec 读取与校验

**Files:**
- Create: `src/env-spec.ts`、`schema/env-spec.schema.json`、`test/vectors/env-spec-vectors.json`、`test/unit/env-spec.test.ts`

**Interfaces:**
- Produces:
  - `export interface EnvSpec { version: 1; name: string; kernelMajor: number; profiles: string[]; timezoneId?: string; locale?: string; viewport?: { width: number; height: number }; colorScheme?: 'light'|'dark'; reducedMotion?: 'reduce'|'no-preference'; geolocation?: { latitude: number; longitude: number; accuracy?: number }; baseUrl?: string; permissions?: string[]; offline?: boolean; extraHttpHeaders?: Record<string,string> }`
  - `export function validateEnvSpec(input: unknown): EnvSpec`（失败抛 `AgilelynxError('env_spec_invalid', message, hint)`，`details: { key?: string; kind: 'json'|'rejected'|'unknown'|'missing'|'type'|'version'|'range' }`）。规则与拒绝键文案逐字同应用 plan Task 7（`REJECTED` 表、未知键 `未知键 "{k}"`）。
  - `export async function loadEnvSpec(path: string, baseDir: string): Promise<{ spec: EnvSpec; absPath: string; text: string }>`（文件不在 → `env_spec_invalid`「找不到 Env Spec 文件：{absPath}」）。
- 向量与 schema 从应用仓 `src-tauri/tests/fixtures/env-spec-vectors.json` 与 `docs/cross-repo/env-spec.schema.json` 原样复制；文件头不加注释（JSON），在 `test/vectors/SOURCE.md` 记来源与复制日期。

- [ ] **Step 1: 写失败测试** `vectors match validator`（逐条 `ok` / `kind` / `key`）；`schema keys equal validator keys`；`relative path resolves against config dir`；`missing file message has absolute path`。
- [ ] **Step 2: 运行** `npx vitest run test/unit/env-spec.test.ts` → FAIL。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 运行** → PASS。
- [ ] **Step 5: Commit** `feat: Env Spec v1 loader and validator`

---

### Task 3: 发现、REST 客户端、错误与假 API

**Files:**
- Create: `src/discovery.ts`、`src/client.ts`、`src/errors.ts`、`test/fake-app.ts`、`test/unit/client.test.ts`

**Interfaces:**
- Produces:
  - `export function resolveAppDataDir(opt?: string): string`；`export async function readDiscovery(dir: string): Promise<{ port: number; token: string }>`（任一文件缺失 / 非法 → `app_not_running`）。
  - `export class AppClient { static async connect(dir: string): Promise<AppClient>; status(): Promise<{version: string; apiVersion: number}>; profiles(): Promise<ProfileItem[]>; start(id: string, body: { headless: boolean; runtime: { timezoneId?: string; locale?: string } }): Promise<StartResult>; stop(id: string): Promise<void>; getBaseline(id: string): Promise<{ storageState: StorageState; savedAt: number }>; putBaseline(id: string, s: StorageState): Promise<void>; createRun(body: NewRun): Promise<string>; patchRun(id: string, body: RunPatch): Promise<void>; postSignals(id: string, signals: Signal[]): Promise<void>; license(): Promise<LicenseStatus> }`。类型按 `local-api-shape.md` v1 逐字段写（camelCase）。
  - `connect`：读发现 → `GET /status`；`apiVersion < 2` → `app_too_old`。每个请求：连接拒绝或 401 → 重读发现文件、换端口令牌重试**一次**；仍失败 → `app_not_running` / `unauthorized`。
  - `export class AgilelynxError extends Error { code: string; reason?: string; hint: string; retryAfter?: number; details?: unknown }`；非 2xx 统一解析 `{error:{code,message,reason?,minKernelBuild?,retryAfter?,deviceLimit?,devicesBound?}}`，`message` 原样取应用的中文 message。
  - `export function hintFor(code: string, reason?: string, extra?: {...}): string`：表 = 包 spec §4（逐行）；`ticket_unavailable` 按 reason 分支：`registration_required` → 「打开 Agilelynx 应用的账号页注册以继续」；`unauthorized` → 「打开 Agilelynx 应用的账号页重新登录」；`payment_required` → 「账号设备数已满：在应用账号页移除一台设备」；`rate_limited` / `service_unavailable` → 「{retryAfter} 秒后重试」；`generation_retired` → 「在应用内核页升级到构建 {minKernelBuild} 或更新」；`ticket_file_expired` → 「向管理员索取新票文件并在应用账号页导入」；`device_not_found` / `network` / `other` → 「详情见应用日志」。
  - `test/fake-app.ts`：`startFakeApp(opts): Promise<FakeApp>`；`FakeApp { dir: string; requests: Req[]; respond(method, pathPattern, status, body) ; restart(): Promise<void> /* 换端口与令牌并重写发现文件 */; setCdpEndpoint(url): void; close() }`；缺省实现 `status`（apiVersion 2）、`profiles`、`start`（返回 `setCdpEndpoint` 给的端点）、`stop`、`baseline`、`runs`、`signals`、`license`。

- [ ] **Step 1: 写失败测试**：`discovery missing → app_not_running`；`apiVersion 1 → app_too_old`；`401 re-reads discovery once then succeeds`（`fake.restart()` 后旧客户端的下一次调用成功，Review Focus 1）；`connection refused after restart retries once`；`error body parsed with retryAfter and counts`；`hint per ticket reason`（逐 reason 断言）；`token never in error message or toString`（令牌串不出现在任一 `AgilelynxError` 的 `message` / `hint` / `stack`）。
- [ ] **Step 2: 运行** → FAIL。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 运行** → PASS。
- [ ] **Step 5: Commit** `feat: discovery, REST client, errors, fake app`

---

### Task 4: 运行层（context 级与页级重放）

**Files:**
- Create: `src/layers.ts`、`test/e2e/layers.spec.ts`

**Interfaces:**
- Consumes: Task 2 `EnvSpec`。
- Produces:
  - `export async function applyContextLayer(ctx: BrowserContext, spec: EnvSpec): Promise<void>`：`offline` → `setOffline`；`extraHttpHeaders` → `setExtraHTTPHeaders`；`permissions` → `grantPermissions`（有 `baseUrl` 时带 `origin`）。
  - `export function installPageReplay(ctx: BrowserContext, spec: EnvSpec): (page: Page) => Promise<void>`：挂 `ctx.on('page')`，对每个页只执行一次（`WeakMap<Page, Promise<void>>` 记忆）；返回的函数用于 `page` fixture 在交出前 await 同一 Promise。页级动作：`setViewportSize`、`emulateMedia({colorScheme, reducedMotion})`、CDP 会话 `Emulation.setGeolocationOverride`、`Emulation.setLocaleOverride({locale})`、`Emulation.setTimezoneOverride({timezoneId})`；页已关闭时吞掉错误。
  - `export function wrapGotoWithBaseUrl(page: Page, baseUrl?: string): void`（相对 URL 用 `new URL(url, baseUrl)`；带 scheme 的原样）。
- 测试用 Playwright 自带 Chromium：`chromium.launch({ args: ['--remote-debugging-port=0'] })` 后 `connectOverCDP` 拿默认 context，模拟应用路径。

- [ ] **Step 1: 写失败测试**：`viewport and media applied to new page`；`popup from target=_blank gets the page layer`（Review Focus 3）；`replay runs once per page`（计数 CDP 调用）；`geolocation override visible to navigator.geolocation`；`relative goto uses baseUrl, absolute untouched`；`offline and headers applied at context level`。
- [ ] **Step 2: 运行** `npx playwright test test/e2e/layers.spec.ts` → FAIL。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 运行** → PASS。
- [ ] **Step 5: Commit** `feat: context and page-level run layers with one-shot replay`

---

### Task 5: worker 会话与 fixtures

**Files:**
- Create: `src/session.ts`、`src/meta.ts`、`src/index.ts`、`test/e2e/fixtures.spec.ts`、`test/e2e/fixtures.config.ts`

**Interfaces:**
- Consumes: Task 2–4。
- Produces:
  - `export interface AgilelynxOptions { agilelynx: { envSpec: string; fallback?: 'error'|'playwright'; freshStorage?: boolean; headless?: boolean; trace?: 'retain-on-failure'|'on'|'off'; appDataDir?: string } }`。`AGILELYNX_ENV` 覆盖 `envSpec`。
  - `export async function openWorkerSession(opts, parallelIndex: number, configDir: string): Promise<WorkerSession>`：按包 spec §3.1–§3.2 顺序：connect → loadEnvSpec → `profiles()` 校验（`profiles[parallelIndex]` 不存在 → `env_spec_invalid`「workers 数超过 Env Spec 的 profiles 数（需要至少 {parallelIndex+1} 个）」；名字不存在 → `profile_not_found`；`kernelMajor` 不符 → `profile_kernel_mismatch`）→ `start`（`headless`、`runtime` = `{timezoneId, locale}` 中有值的键）→ `cdpReady === false` 时 `stop` 再 `start` 一次 → `connectOverCDP` → 默认 context 恰一个（否则断开并抛 `internal`「CDP 默认上下文数为 {n}」）→ UA 含 `Chrome/{kernelMajor}.`（否则断开并抛 `kernel_mismatch`）→ `applyContextLayer` → `installPageReplay`。
  - `WorkerSession { mode: 'agilelynx'|'fallback'; spec: EnvSpec; specPath: string; profileName?: string; profileId?: string; context: BrowserContext; browser: Browser; kernelBuild?: number; chromiumVersion?: string; replay(page): Promise<void>; close(): Promise<void> }`；`close` = `browser.close()`（只断开）→ `stop`，两步都吞错误并 `console.warn`。
  - fixtures（`src/index.ts`，`test = base.extend<{}, {agilelynx…}>`）：worker 级 `agilelynxSession`；测试级 `context`（返回会话 context，不新建不关闭；原生 `use.trace` 非 `'off'` 时优先，否则 tracing 按 `agilelynx.trace`，失败打印 `npx playwright show-trace <path>`）；`page`（新开页 → `await replay(page)` → `wrapGotoWithBaseUrl` → 交出；失败时截图附件；结束关闭）；`browser` fixture 抛错「身份是持久 context，请用 `context` / `page`」；每个测试 `testInfo.attach('agilelynx-meta', { body: JSON.stringify({ project, profileName, kernelBuild, chromiumVersion, mode, consoleErrors, failedRequests }), contentType: 'application/json' })`。
  - `meta.ts`：`trackPage(page): Counters`（`console` type `error` 计数、`requestfailed` 计数），由 `context.on('page')` 对所有页挂上，按测试清零。
  - 用户设置原生 `use.trace` 且其 mode 非 `'off'` 时，原生 tracing 优先，`agilelynx.trace` 让位并警告一次「检测到 use.trace：由 Playwright 原生 tracing 记录，agilelynx.trace 不生效」。原生未设置或为 `'off'` 时仍由包的 trace 选项控制（owner 2026-11-10，D4；仅修正文档，对齐既有 README / 实现）。

- [ ] **Step 1: 写失败测试**（`fixtures.config.ts` 用假 API + 自带 Chromium CDP，`workers: 2`）：`two workers use two profiles by parallelIndex`（假 API 收到两个不同 id 的 `start`）；`worker restart after crash reuses same profile`（一个测试 `process.exit` 模拟 worker 崩溃，Review Focus 2：重启后的 `start` id 与原来相同、无越界错误）；`more workers than profiles fails with needed count`；`kernel major mismatch error`；`cdpReady false triggers stop+start once`；`stop called on worker teardown`；`meta attachment present and has no token`；`browser fixture throws helpful error`；`failure prints show-trace path`。
- [ ] **Step 2: 运行** `npx playwright test -c test/e2e/fixtures.config.ts` → FAIL。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 运行** → PASS。
- [ ] **Step 5: Commit** `feat: worker session and fixtures`

---

### Task 6: fallback（T19）

**Files:**
- Create: `src/fallback.ts`、`test/e2e/fallback.spec.ts`
- Modify: `src/session.ts`

**Interfaces:**
- Produces: `export async function openFallbackSession(spec: EnvSpec): Promise<WorkerSession>`：`chromium.launch({ headless })` + `newContext({ viewport, colorScheme, reducedMotion, geolocation, permissions, offline, extraHTTPHeaders, timezoneId, locale, baseURL })`；`mode: 'fallback'`；`console.warn` 一次「未使用 Agilelynx：版本与身份未钉住」。触发条件（且 `fallback === 'playwright'`）：`app_not_running`、`kernel_missing`；其他错误（含全部 `ticket_unavailable`、`profile_busy`）照常抛出。fallback 模式下 `context` fixture 每个测试新建并关闭 context。

- [ ] **Step 1: 写失败测试**：`no app + fallback=playwright runs with warning`；`ticket_unavailable never falls back`；`kernel_missing falls back`；`fallback=error throws app_not_running with hint`。
- [ ] **Step 2: 运行** → FAIL。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 运行** → PASS。
- [ ] **Step 5: Commit** `feat: playwright fallback`

---

### Task 7: 基线恢复（`freshStorage`）——先 spike

**Files:**
- Create: `src/storage.ts`、`test/e2e/fresh-storage.spec.ts`、`docs/spikes/fresh-storage.md`
- Modify: `src/session.ts`、`src/index.ts`

**Interfaces:**
- Consumes: Task 3 `getBaseline`；Task 5 会话。
- Produces:
  - `export async function restoreBaseline(ctx: BrowserContext, state: StorageState, touchedOrigins: Set<string>): Promise<void>`：`clearCookies()` → 对 `touchedOrigins ∪ state.origins` 每个 origin 经 CDP `Storage.clearDataForOrigin({ origin, storageTypes: 'local_storage,session_storage,indexeddb,cache_storage,service_workers' })` → `addCookies(state.cookies)` → 写回每个 origin 的 localStorage（方式由 spike 定）。
  - `touchedOrigins`：会话对每个页的 `framenavigated`（主框架）记录 origin，按测试清空。
  - fixtures：`freshStorage: true` 时 worker 启动 `getBaseline` 一次（404 → 抛 `baseline_missing`，hint 带 `npx agilelynx baseline save --env {specPath} --profile {profileName}`），存内存；每个测试 `page` 交出前调 `restoreBaseline`。

- [ ] **Step 1: spike**（throwaway，写结论到 `docs/spikes/fresh-storage.md`）：比较 A「临时页 `goto(origin)` + `evaluate(localStorage.setItem)`」与 B「CDP `DOMStorage.enable` + `DOMStorage.setDOMStorageItem({storageId:{securityOrigin, isLocalStorage:true}})` 免导航」：同一 worker 连续 50 个测试的总耗时、跨 origin 残留、popup 之后的残留、对 `http://localhost` 与 `https` 源都可用。选耗时低且三项残留检查都过的一种；都过时选 B。
- [ ] **Step 2: 写失败测试**：`baseline cookies and localStorage present at test start`；`other-origin localStorage and popup state cleared`（Review Focus 5）；`50 sequential tests stay under budget`（预算 = spike 测得均值 × 1.5，写进测试常量并注释来源）；`missing baseline error carries save command`。
- [ ] **Step 3: 运行** → FAIL。
- [ ] **Step 4: 实现**。
- [ ] **Step 5: 运行** → PASS。
- [ ] **Step 6: Commit** `feat: freshStorage baseline restore`（spike 文档同提交）

---

### Task 8: reporter

**Files:**
- Create: `src/reporter.ts`、`test/e2e/reporter.spec.ts`、`test/unit/reporter.test.ts`

**Interfaces:**
- Consumes: Task 2 `loadEnvSpec`、Task 3 `AppClient`、Task 5 `agilelynx-meta` 附件。
- Produces: `export default class AgilelynxReporter implements Reporter`：
  - `onBegin(config, suite)`：对每个 project 解析 `project.use.agilelynx.envSpec`（`AGILELYNX_ENV` 覆盖）→ 校验 → `createRun({ workers: config.workers, playwrightVersion: config.version, packageVersion, projects: [{ project, envSpecPath, envSpec, kernelMajor, profiles, mode: 'agilelynx' }] })`。应用不可用 → `console.warn('[agilelynx] 未登记本次运行：…')` 后全部 no-op；`env_spec_invalid` → 警告带校验信息。
  - `onTestEnd(test, result)`：组装 `Signal { seq, testId: test.id, titlePath: test.titlePath(), file, line, project, status: result.status, expectedStatus: test.expectedStatus, durationMs: result.duration, retry: result.retry, parallelIndex: result.parallelIndex, profileName, errorMessage, consoleErrors, failedRequests, attachments: [{name, path, contentType}] }`（`profileName` / 计数取 `agilelynx-meta`；`errorMessage` 截 4096 字节）；攒批：满 50 条或距上次冲刷 2000 ms → `postSignals`。首次见到某 project 的 meta → `patchRun({ projects: [{ project, kernelBuild, chromiumVersion, mode }] })`（meta 的 `mode` 为 `fallback` 时据此改写，应用 plan Task 9 的 `ProjectPatch.mode`）。
  - `onEnd(result)`：冲刷 → `patchRun({ status, endedAt, totals })`；总耗时上限 5000 ms（`Promise.race`），超时警告；返回 `undefined`（不改退出码）。
  - `printsToStdio()` 返回 `false`。

- [ ] **Step 1: 写失败测试**：单元 `batches at 50 and at 2000ms`、`onEnd flush bounded by 5s`、`error message truncated on char boundary`；集成 `run registered with project env spec`、`signals carry parallelIndex and profileName`、`fallback project patched to mode fallback`、`app down: one warning, same exit code`（Review Focus 4：对比不带 reporter 的退出码）、`multi-project config registers both projects`。
- [ ] **Step 2: 运行** → FAIL。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 运行** → PASS。
- [ ] **Step 5: Commit** `feat: reporter`

---

### Task 9: CLI（`baseline save`、`doctor`）

**Files:**
- Create: `src/cli.ts`、`test/unit/cli.test.ts`、`test/e2e/cli.spec.ts`

**Interfaces:**
- Produces: `agilelynx baseline save --env <file> --profile <name> [--no-wait]` 与 `agilelynx doctor [--env <file>]`；参数解析用 `node:util` `parseArgs`。
  - `baseline save`：connect → `profiles()` 找名字 → `start({ headless: false, runtime })` → `connectOverCDP` → 未带 `--no-wait` 时打印「在打开的窗口里把登录态准备好，然后按回车」并等 stdin 一行 → `context.storageState()` → `putBaseline` → `browser.close()` → `stop`；打印「已保存基线：{o} 个站点，{c} 个 cookie」。`profile_busy` → 「请先关闭该身份的手工窗口」。⛔ 打印任何 cookie 名或值。
  - `doctor`：逐行 `✓` / `✗`：发现文件、`apiVersion`、Env Spec 校验（给 `--env` 时）、Profile 存在与大版本、内核已装（`GET /kernels`）、票状态（`GET /license`：`mode`、到期、`renewAfter`）。不启动内核。退出码：全部 ✓ → 0，否则 1。
  - `AppClient` 增 `kernels(): Promise<KernelItem[]>`。

- [ ] **Step 1: 写失败测试**：`save --no-wait puts storageState and stops`；`save waits for enter`（向 stdin 写 `\n`）；`save output has counts but no cookie values`；`doctor all green exit 0`；`doctor missing app exit 1`。
- [ ] **Step 2: 运行** → FAIL。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 运行** → PASS。
- [ ] **Step 5: Commit** `feat: agilelynx CLI (baseline save, doctor)`

---

### Task 10: 文档、消费者示例、对真应用验收与发布准备

**状态（2026-12-02）：未完成。** 当前候选身份、自动验证和剩余输入统一见[候选证据](../cross-repo/2026-11-17-m2-readiness.md)。可用的品牌开发内核用于隔离真应用验收，分别记录构建与票源。M2 与联合发布边界见 [AGENTS.md](../../AGENTS.md#发布边界)；示例落点决定见[设计 Q-F](../specs/2026-10-30-m2-playwright-package-design.md#10-owner-决定)（owner 2026-11-01 生效）。

**Files:**
- Modify: `README.md`（安装、配置、Env Spec、`freshStorage`、reporter、CLI、fallback、错误表、要求的应用版本 `apiVersion ≥ 2`）、`CHANGELOG.md`（`0.1.0`）、`package.json`（`version: 0.1.0`、`publishConfig.provenance: true`、`files`）
- app 的 `examples/playwright-basic/`：独立消费者项目，不进 app 根构建/测试，CI 不跑真应用示例；规则归 app `examples/README.md`，示例及原验收表由 app 维护。

- [ ] **Step 1: 真应用验收**（mac，应用 plan Task 6–10 已合入，Agilelynx edition 内核 K1；若只有一个大版本，N-1 用同 edition dev 构建并在记录里注明）：消费者示例 ① 两个 Env Spec 各跑一次，`workers=2`，全绿；② 应用「测试报告」页出现两次运行、档案与构建号正确；③ `baseline save` + `freshStorage` 判据通过；④ 断网（票在 TTL 内）跑一次全绿。结果写进 app `examples/playwright-basic/README.md` 的「验收记录」表（日期、环境、内核构建号、结果；⛔ 本机路径）。app `demo/README.md` 保留原历史记录。
- [x] **Step 2: 本地检查**：当前合并树的构建、单测、集成和最低 Node/Playwright 独立消费者检查通过。命令、计数与环境见候选证据。
- [ ] **Step 3: 发布准备**：当前 `main` 的包已做源码绑定重打包和独立安装；候选验证与 tag 证据按原发行门禁收尾。
- [ ] **Step 4: 0.1.0 联合发布**：满足入口所列联合条件并获 owner 发布授权后，才执行 npm 发布、仓转公开与示例公开等动作。

---

## 不在本 plan

- 应用侧改动（REST v1、Env Spec 存储、运行登记、基线存储）：`2026-10-30-m2-app.md`。
- 失败包（M3）。

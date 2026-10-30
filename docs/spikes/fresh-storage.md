# Spike：`freshStorage` 写回 localStorage 的方式

日期：2026-10-31。spike 脚本是一次性代码，未提交；本文记录结论。决定见 package spec §5.2 第 3 条。

## 环境

- 浏览器：Playwright 1.64.1 自带 Chromium（Chrome for Testing 156），`--headless=new`、`--remote-debugging-port=0` 起进程，`chromium.connectOverCDP` 连上后用默认 context（与 `test/cdp-browser.ts` 相同的启动方式，另加 `--ignore-certificate-errors`）。
- 站点全在本机，不出网：一个 Node HTTP 服务同时充当 `http://localhost:<port>`（基线 origin）与 `http://127.0.0.1:<port>`（「另一个 origin」）；一个 Node HTTPS 服务（运行时用 `openssl` 生成的自签证书）充当 `https://localhost:<port>`（基线 origin）。
- 机器：Apple M4 Pro（macOS）。

## 流程

每次「测试」= 恢复基线（计时）→ 新开页，检查基线 cookie 与两个基线 origin 的 localStorage 都在、另一个 origin 无残留 → 在另一个 origin 写 localStorage 与 sessionStorage → 在另一个 origin 打开页面并点 `target=_blank` 链接开 popup，popup 写 localStorage、sessionStorage 与 cookie → 关测试页（popup 有一组保持打开，一组同样关掉）。连续 50 次。

恢复的公共部分：`clearCookies()` → 对 `touchedOrigins ∪ 基线 origins` 逐个 `Storage.clearDataForOrigin`（`local_storage,session_storage,indexeddb,cache_storage,service_workers`）→ `addCookies(基线 cookies)` → 写回 localStorage（A 或 B）。`touchedOrigins` 来自 `context.on('page')` + 主框架 `framenavigated`，popup 也算。

- **A**：临时页 `page.route('**/*')` 统一回一个空 HTML（不碰被测站点，站点脚本不运行），`goto(origin)` + `evaluate(localStorage.setItem)`，写完关掉临时页。
- **B**：页级 CDP 会话 `DOMStorage.enable` + `DOMStorage.setDOMStorageItem({ storageId: { securityOrigin, isLocalStorage: true } })`，不导航。

## 结果

| | 50 次平均（ms / 次恢复） | 最大（ms） | 跨 origin 残留 | popup 之后的残留 | `http://localhost` 与 `https` 都可用 |
|---|---|---|---|---|---|
| A（popup 保持打开） | 82.6（三次运行：81.9 / 82.6 / 82.6） | 129 | 无（0/49） | 无（0/49） | 是 |
| A（popup 每次关掉） | 79.4（两次运行：79.4 / 79.4） | 130 | 无（0/49） | 无（0/49） | 是 |
| B | — | — | — | — | **否**：第一次写入即报 `Frame not found for the given storage id` |

- B 用 `storageId.storageKey`（`<origin>/`）代替 `securityOrigin` 结果相同。内核只在已有该 origin 的框架时接受 `DOMStorage` 写入，所以「免导航」不成立；要让它可用就得先导航出一个该 origin 的框架，那就是 A 再多一步。
- 反证：去掉恢复只保留第一次的基线写入，10 次里跨 origin 与 popup 残留各被查出 9 次，说明检查本身有效。
- `Storage.clearDataForOrigin` 发在浏览器级 CDP 会话（`newBrowserCDPSession`）上返回 `Internal error`；必须发在页级会话上。实现用临时页自己的会话。
- 另测：context 处于 `setOffline(true)` 时 A 照常可用（`route.fulfill` 不走网络）。

## 结论

选 **A**。B 在两种 origin 上都不可用，规则「耗时低且三项残留检查都过」只剩 A。

实现要点（`src/storage.ts`）：

- 临时页在恢复开始时新开，结束时关闭；它自己的 CDP 会话负责 `Storage.clearDataForOrigin`，不依赖默认 context 的初始页。
- 临时页的所有请求由 `page.route` 回空 HTML，恢复期间不访问被测站点。
- 除 `touchedOrigins` 与基线 origin 外，恢复时仍打开的每个页（含整个 worker 都开着的初始页）所在 origin 也一并清掉。
- 临时页先等页级运行层重放与初始加载完成再导航；首次 `goto` 遇 `net::ERR_ABORTED` 重试一次。
- 恢复完成后清空 `touchedOrigins`。
- 测试打开的其他页（popup 等）在每个测试结束时由 fixture 关掉，默认 context 的初始页不动。

## 性能测试的预算

`test/e2e/fresh-storage.spec.ts` 的「50 sequential tests stay under budget」按 spike 均值 × 1.5 定预算：82.6 × 1.5 ≈ 124 ms。CI（Windows / Linux 托管机）比本机慢，124 ms 的余量只有约 40 ms，容易偶发失败，所以设下限 250 ms：预算 = max(124, 250) = **250 ms / 次恢复（50 次平均）**。这个数仍能抓住数量级的退化（例如每次恢复多一次真实导航或多一次内核重启）。

### CI 实测与 CI 预算（裁定 R18）

预算是回归守卫，不是 SLA。GitHub 托管机上同一测试的实测均值（CI run 41089394146）：ubuntu-latest 298 ms、windows-latest 651 ms，都超过了 250 ms 下限；macos-latest 通过，但日志里没有它的均值（未知）。所以 `process.env.CI` 下按 OS 取更高的下限，约为实测的 3 倍：

| 环境 | 预算（ms / 次恢复，50 次平均） |
|---|---|
| 本机（无 `CI`） | 250（spike 均值 × 1.5 ≈ 124，取下限 250） |
| CI，Linux | 900 |
| CI，Windows | 2000 |
| CI，macOS | 250（不变） |

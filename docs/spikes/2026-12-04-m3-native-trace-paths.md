# M3 原生 Trace 路径排除调研

Playwright Test 1.64.1 没有公开的录制前设置，可在保留普通文件测试的原生失败／超时 Trace、动作、断言和原始 ZIP 的同时排除本机路径。当前消费方继续按现有规则登记可证明的原件。App 的常规 Trace 内容准入保持开放。

## 固定范围

包运行基线 `1174cbab9325f98d24cdfac151c228ede7d11c72`，文档基线 `ca64f365df4fbba407381b2fe524fe95c2029578`，登记版本 `failure-file-source-v1`。App 固定 `95a83279844593d4706290ddf9201d9da330b2c1`，依据为 `docs/cross-repo/m3-failure-capture/file-sources.md`（SHA-256 `c811ad5a72af6d9e2245b4cf3372667a7f0862c997f8c71fb1d7d2149e008ff1`）和 `scripts/check-m3-trace-container.mjs`（`967efc5fa116f002b7df34a7d9400e91f49850011567db6a62f628a27d432b18`）。

本次只读检查 macOS arm64、Node 22.16.0 和锁定 Playwright Test／Core 1.64.1，用其配套 Chromium 156.0.8078.4 和回环合成网页。夹具用普通文件测试打开可见页面、点击并作真实断言。包 dev 内核和 App 内容核对各有自己的验收证据。ZIP 字节在读取前后逐字一致，净化报告仅给字段名、命中计数和原件摘要。

锁文件 SHA-256 `a32910669c729ab9b83664d601d6cdb70d79f9ad50f963dc0de8bfc19de5c782`。锁定安装的 `playwright/lib/worker/workerProcessEntry.js` 为 `b7ae55d578fb3a2a6bd4d9acc0abf93146ae1d9062330bbc0e3f82acbff751b8`，`playwright-core/lib/coreBundle.js` 为 `829521b67ed7be90c7d6d6098ff39f2241562d47e4ad7ccab13710924a56001d`。

## 公开选项与写入路径

| 控制 | 锁定源码和结果 |
| --- | --- |
| `sources: false` | `playwright/lib/worker/workerProcessEntry.js:639` 关闭 runner 从堆栈文件打包 `src/` 副本。`playwright-core/lib/coreBundle.js:57221` 单独控制浏览器包装阶段的源码副本。两个分支外仍写调用栈。 |
| `attachments: false` | `workerProcessEntry.js:633` 仅从 `after` 事件移除附件。原生错误对象、路径字段和另行记录的浏览器栈仍进入 ZIP。 |
| `screenshots: false`、`snapshots: false` | 关闭画面、DOM 快照及该浏览器流的 HAR 记录。普通动作仍在浏览器 Trace，Core 的 DOM 开关从 `coreBundle.js:26932` 控制 HAR。 |
| `test.step` 的 `box` 与 `location` | `playwright/lib/common/index.js:2411` 将自定义位置给指定 step。`workerProcessEntry.js:994` 另行记录普通步骤的栈，`coreBundle.js:65402` 将浏览器调用帧独立交给 Trace。原生动作和超时仍含路径。 |
| `trace: 'off'` | 相同夹具保留相同结果及退出码，关闭整个原生录制。 |
| `context.tracing` | 浏览器操作和网络仍可由客户端栈进入 Trace。公开库接口缺少 Playwright Test 的断言录制，无法替代原测试 Trace。 |

公开契约只有触发／保留策略和这些内容开关，锁定类型见 `playwright/types/test.d.ts:7261`。逐步位置和库级录制分别是另一层接口。 [Playwright Test Trace 选项](https://playwright.dev/docs/api/class-testoptions#test-options-trace) · [test.step](https://playwright.dev/docs/api/class-test#test-step) · [Tracing](https://playwright.dev/docs/api/class-tracing)

| 原件流 | 录制与落盘 |
| --- | --- |
| `test.trace` 的 `before.stack[].file` | API 步骤在 `playwright/lib/index.js:99` 收到调用帧，其他步骤在 `workerProcessEntry.js:994` 取得自己的栈。`workerProcessEntry.js:709` 将结构化栈放入事件，:675 把原事件写入 ZIP。 |
| `test.trace` 的 `after.error.stack`、`error.stack[].file` | `workerProcessEntry.js:1021` 和 :1053 处理步骤错误；:686 独立解析测试失败的错误栈。普通断言和 runner 超时保留这些流。 |
| 浏览器 `N-trace.trace` 的 `after.error.stack` 和头部 title | `coreBundle.js:26819` 将底层调用错误写入浏览器事件，普通断言轮测到 Playwright 安装目录的绝对路径。浏览器 `context-options.title` 在本样本另含相对测试文件名，来源见 `workerProcessEntry.js:590`。 |
| 浏览器 `N-trace.stacks` 的 `files[]` | 客户端在 `coreBundle.js:58695` 抓调用栈，:65402 转送；:6416 把文件名编码为表，:57215 在是否打包源码之前独立写 `trace.stacks`。Runner 合并时加成员前缀。 |
| 源码副本、附件和页面数据 | 源码与附件是各自的 ZIP 成员。错误上下文附件也可携带相对文件名和片段。网络、DOM、标准输出、错误消息及用户附件可承载输入字符串，公开选项没有跨流的统一路径过滤承诺。本次合成 HTML 未注入这些额外路径。 |

## 可复跑对照

从仓根执行，使用 Node 22.16.0、Python 3、`package-lock.json` 的 Playwright 1.64.1 和已安装的配套 Chromium。新目录中保留原始 Trace、Playwright JSON 与仅含计数和摘要的 `evidence.json`。时间戳和回环端口使不同轮次的 ZIP 摘要自然不同。

```sh
evidence=$(mktemp -d)
node test/spikes/native-trace-paths/run.mjs --out "$evidence/recordings"
```

每组含普通断言失败、runner 超时和通过对照。五组 Playwright 均退出 1，通过对照均无保留 ZIP。调研驱动对原始退出码、原动作、路径字段及开关差异逐项断言。

| 配置 | 尝试 | 原件字节数 | 原件 SHA-256 |
| --- | --- | ---: | --- |
| 默认保留失败 | 断言失败 | 13228 | `02337220ece883fedcdb7d2744fe560615c4f658ac6c46ee6e9e47dcdb73714c` |
| 默认保留失败 | 超时 | 11782 | `2b660837eecf689dda9841c1cd57001fc3d7684a7fd4111ec73ef411b188a770` |
| 保留 DOM／HAR，关闭源码、附件和截图 | 断言失败 | 6617 | `9aa73e4a3c7f9b32fab16d52a704ce45aa188a497eeec30c82db751e3b55ebf4` |
| 保留 DOM／HAR，关闭源码、附件和截图 | 超时 | 5847 | `30b7800d079cb79d7ba8ef4f0e6efb239a3e3b0116199f45f550c39a19e4e349` |
| 四个内容开关均关闭 | 断言失败 | 4750 | `25e23f52a4db5e7186c88cf8b1ce8286465c1950f60901c2319e12b7d0d7d07e` |
| 四个内容开关均关闭 | 超时 | 3950 | `6ecb9defdb9d2c83abe8903da4dc2e0c8a80dc73424e50b0a7da6695a5ae2452` |
| 四开关关闭，断言外加自定义位置的 boxed step | 断言失败 | 4727 | `fce040dd82ed31ba04b0612eccb0349a4905b78b138fe5e63bdab89e7580fdea` |
| 同组未加 boxed step 的超时用例 | 超时 | 3959 | `cecfbf40d382cf4b339a468324ca25d145540381409ee6d00a204b9b3106ad93` |

净化 `evidence.json` SHA-256 `915a07afb9b33c5e8bb2238e06e7e7f55adc45ed553b98697ae981f1acb71480`。四项关闭的断言原件仍命中 9 个 runner 步骤绝对位置、1 个步骤错误栈、2 个失败错误帧、2 个浏览器栈文件表项和 1 个浏览器错误栈。boxed 对照写入了指定的步骤位置，仍保留普通步骤、浏览器错误栈及 2 个绝对栈文件表项。关闭 Trace 的一组无任何 ZIP。

## 产品与上游边界

原件继续作为 Playwright 的本地调试材料，并沿原登记契约保留真实版本及摘要。若要让常规原件进入 App，需要上游提供能同时控制 runner 步骤、测试与浏览器错误、浏览器调用栈表的录制前能力，以及独立审核后的固定版本和原件对照。若改变接受含路径原件的策略，或另行定义派生格式，需要新的产品决定。

路径只是 App 准入条件之一。固定 App 正例只证明单次拦截的 HTML 响应、一次可见点击、空调用栈及固定失败内容在有限 macOS 头部和 ZIP 布局下可验。普通断言、真实服务响应、多动作及实际 dev 请求头仍各需实证。本次没有运行 App 文件核对或开启主窗范围，API3 采样异常继续开放。

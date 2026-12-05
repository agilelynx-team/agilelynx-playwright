import { test as base, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { dirname } from 'node:path';
import { AgilelynxError } from './errors.js';
import { wrapGoto } from './layers.js';
import { resetCounters, type MetaBody } from './meta.js';
import { beginLiveCapture, captureBeforeClose, liveCaptureDeadline } from './live-capture.js';
import { failureCaptureForSession } from './failure-capture.js';
import { attachNativeFailureFile, watchNativeFailureFiles } from './file-source-worker.js';
import { openWorkerSession, rawTraceForSession, warn, WORKER_SETUP_TIMEOUT_MS, type AgilelynxConfig, type WorkerSession } from './session.js';

// Everything from @playwright/test (Page, Locator, devices, defineConfig, …), so test files change
// only their import source (package spec §1, §2.1). The explicit `test` / `expect` exports below
// take precedence over these star re-exports.
export * from '@playwright/test';
export { AgilelynxError, hintFor } from './errors.js';
export type { EnvSpec, EnvSpecV2, ScenarioSpec } from './env-spec.js';
export { AppClient } from './client.js';
export type { ProfileItem, StartResult, StorageState, LicenseStatus, Signal, ProfileAccessStatus, ProfileAccessItem, ProfileAccessLimit } from './client.js';
export type { AgilelynxOptions, AgilelynxConfig, WorkerSession } from './session.js';
export type { Counters, MetaBody } from './meta.js';
export { expect };

export interface AgilelynxWorkerFixtures {
  agilelynx: AgilelynxConfig;
  agilelynxSession: WorkerSession;
}
interface AgilelynxTestFixtures {
  _agilelynxMeta: void;
}

/** Playwright prints only message and stack; surface the hint as a warning next to it. */
function warnHint(e: unknown): void {
  if (e instanceof AgilelynxError && e.hint) warn(`${e.code}：${e.hint}`);
}

const failed = (testInfo: TestInfo): boolean => testInfo.status !== testInfo.expectedStatus;

/** Start agilelynx tracing on `context`; the returned function stops it and attaches the trace as needed. */
async function startTracing(
  context: BrowserContext,
  mode: 'retain-on-failure' | 'on' | 'off',
  testInfo: TestInfo,
): Promise<() => Promise<void>> {
  if (mode === 'off') return async () => {};
  try {
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true, title: testInfo.title });
  } catch (e) {
    // Playwright's own use.trace recorder may already trace this context; leave it to that one.
    const msg = e instanceof Error ? e.message : String(e);
    if (!/already started/i.test(msg)) warn(`无法开始 tracing：${msg}`);
    return async () => {};
  }
  return async () => {
    // The context may be gone (e.g. lost connection); never let that mask the test's own result.
    try {
      if (mode === 'on' || failed(testInfo)) {
        const path = testInfo.outputPath('trace.zip');
        await context.tracing.stop({ path });
        await attachNativeFailureFile(testInfo, 'trace', path, 'application/zip');
        if (failed(testInfo)) console.log(`[agilelynx] trace: npx playwright show-trace ${path}`);
      } else {
        await context.tracing.stop();
      }
    } catch (e) {
      warn(`无法保存 tracing：${e instanceof Error ? e.message : String(e)}`);
    }
  };
}

let traceWarned = false;

export const test = base.extend<AgilelynxTestFixtures, AgilelynxWorkerFixtures>({
  agilelynx: [{ envSpec: '' }, { scope: 'worker', option: true }],

  agilelynxSession: [
    async ({ agilelynx, headless }, use, workerInfo) => {
      // Ruling R8: Playwright's own use.trace records this context too and starts first, so it wins.
      const userTrace = (workerInfo.project.use as { trace?: unknown }).trace;
      const nativeMode = typeof userTrace === 'string' ? userTrace : (userTrace as { mode?: string } | undefined)?.mode;
      if (nativeMode !== undefined && nativeMode !== 'off' && !traceWarned) {
        traceWarned = true;
        warn('检测到 use.trace：由 Playwright 原生 tracing 记录，agilelynx.trace 不生效');
      }
      const configFile = workerInfo.config.configFile;
      const configDir = configFile ? dirname(configFile) : process.cwd();
      let session: WorkerSession;
      try {
        session = await openWorkerSession(agilelynx, workerInfo.parallelIndex, configDir, headless, workerInfo.project.name, workerInfo.workerIndex);
      } catch (e) {
        warnHint(e);
        throw e;
      }
      try {
        await use(session);
      } finally {
        await session.close();
      }
    },
    { scope: 'worker', timeout: WORKER_SETUP_TIMEOUT_MS },
  ],

  // The identity is a persistent context reached over CDP; there is no Browser to hand out.
  browser: [
    async ({}, use) => {
      void use;
      throw new AgilelynxError(
        'browser_unavailable',
        '没有 browser fixture：Profile 是持久 context，请用 `context` / `page`',
        '在测试参数里改用 context 或 page',
      );
    },
    { scope: 'worker' },
  ],

  // agilelynx: the same persistent context for every test, never created or closed here. With
  // freshStorage it is put back to the baseline first; either way, pages the test opened (popups
  // included) are closed after it, the initial page never.
  // fallback: a fresh native context per test, closed at the end (freshStorage has nothing to do).
  context: async ({ agilelynxSession, agilelynx }, use, testInfo) => {
    const own = agilelynxSession.mode === 'fallback';
    const context: BrowserContext = own ? await agilelynxSession.newContext!() : agilelynxSession.context;
    if (!own) await agilelynxSession.restoreStorage?.();
    const stopTracing = await startTracing(context, agilelynx.trace ?? 'retain-on-failure', testInfo);
    if (!own) {
      try { beginLiveCapture(context, agilelynxSession, testInfo); } catch { /* optional capture */ }
    }
    try {
      await use(context);
    } finally {
      await captureBeforeClose(testInfo, true);
      await stopTracing();
      if (own) await context.close().catch(() => {});
      else await agilelynxSession.closeTestPages?.();
    }
  },

  // A new page per test; the default context's initial page is left alone.
  page: async ({ context, agilelynxSession }, use, testInfo) => {
    const page: Page = await context.newPage();
    try {
      await agilelynxSession.replay(page);
      // Always wrapped (first-goto ERR_ABORTED retry); baseUrl only in agilelynx mode, fallback has
      // Playwright's native baseURL.
      wrapGoto(page, agilelynxSession.mode === 'agilelynx' ? agilelynxSession.spec.baseUrl : undefined);
      await use(page);
    } finally {
      await captureBeforeClose(testInfo);
      if (failed(testInfo) && !page.isClosed()) {
        const path = testInfo.outputPath('failure.png');
        const shot = await page.screenshot({ path }).catch(() => undefined);
        if (shot) await attachNativeFailureFile(testInfo, 'screenshot', path, 'image/png', shot);
      }
      await page.close().catch(() => {});
    }
  },

  _agilelynxMeta: [
    async ({ agilelynxSession: s }, use, testInfo) => {
      resetCounters(s.counters);
      const fileState = failureCaptureForSession(s)?.fileState;
      const userTrace = (testInfo.project.use as { trace?: unknown }).trace;
      const nativeMode = typeof userTrace === 'string' ? userTrace : (userTrace as { mode?: string } | undefined)?.mode;
      const rawTrace = nativeMode && nativeMode !== 'off' ? rawTraceForSession(s) : undefined;
      if (fileState || rawTrace) try {
        watchNativeFailureFiles(testInfo, fileState ? { state: fileState, deadline: clock => liveCaptureDeadline(testInfo, clock) } : undefined,
          rawTrace);
      } catch { /* optional proof */ }
      await use();
      const body: MetaBody = {
        project: testInfo.project.name,
        profileName: s.profileName,
        kernelBuild: s.kernelBuild,
        chromiumVersion: s.chromiumVersion,
        mode: s.mode,
        consoleErrors: s.counters.consoleErrors,
        failedRequests: s.counters.failedRequests,
        ...(s.runId !== undefined ? { runId: s.runId } : {}),
        ...(s.profileUsageId !== undefined ? { profileUsageId: s.profileUsageId } : {}),
        ...(s.accountContextId !== undefined ? { accountContextId: s.accountContextId } : {}),
      };
      await testInfo.attach('agilelynx-meta', { body: JSON.stringify(body), contentType: 'application/json' });
    },
    { auto: true },
  ],
});

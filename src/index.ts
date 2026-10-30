import { test as base, expect, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { AgilelynxError } from './errors.js';
import { wrapGotoWithBaseUrl } from './layers.js';
import { resetCounters, type MetaBody } from './meta.js';
import { openWorkerSession, warn, type AgilelynxConfig, type WorkerSession } from './session.js';

export { AgilelynxError, hintFor } from './errors.js';
export type { EnvSpec } from './env-spec.js';
export { AppClient } from './client.js';
export type { ProfileItem, StartResult, StorageState, LicenseStatus, Signal } from './client.js';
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

let traceWarned = false;

export const test = base.extend<AgilelynxTestFixtures, AgilelynxWorkerFixtures>({
  agilelynx: [{ envSpec: '' }, { scope: 'worker', option: true }],

  agilelynxSession: [
    async ({ agilelynx }, use, workerInfo) => {
      const userTrace = (workerInfo.project.use as { trace?: unknown }).trace;
      if (userTrace !== undefined && !traceWarned) {
        traceWarned = true;
        warn('已由 agilelynx.trace 接管 tracing');
      }
      const configFile = workerInfo.config.configFile;
      const configDir = configFile ? dirname(configFile) : process.cwd();
      let session: WorkerSession;
      try {
        session = await openWorkerSession(agilelynx, workerInfo.parallelIndex, configDir);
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
    { scope: 'worker', timeout: 120_000 },
  ],

  // The identity is a persistent context reached over CDP; there is no Browser to hand out.
  browser: [
    async ({}, use) => {
      void use;
      throw new AgilelynxError(
        'browser_unavailable',
        '没有 browser fixture：身份是持久 context，请用 `context` / `page`',
        '在测试参数里改用 context 或 page',
      );
    },
    { scope: 'worker' },
  ],

  // Same context for every test of the worker: never created or closed here.
  context: async ({ agilelynxSession, agilelynx }, use, testInfo) => {
    const context: BrowserContext = agilelynxSession.context;
    const mode = agilelynx.trace ?? 'retain-on-failure';
    let tracing = false;
    if (mode !== 'off') {
      try {
        await context.tracing.start({ screenshots: true, snapshots: true, sources: true, title: testInfo.title });
        tracing = true;
      } catch (e) {
        // Playwright's own use.trace recorder may already trace this context; leave it to that one.
        const msg = e instanceof Error ? e.message : String(e);
        if (!/already started/i.test(msg)) warn(`无法开始 tracing：${msg}`);
      }
    }
    try {
      await use(context);
    } finally {
      if (tracing) {
        if (mode === 'on' || failed(testInfo)) {
          await mkdir(testInfo.outputDir, { recursive: true });
          const path = join(testInfo.outputDir, 'trace.zip');
          await context.tracing.stop({ path });
          await testInfo.attach('trace', { path, contentType: 'application/zip' });
          if (failed(testInfo)) console.log(`[agilelynx] trace: npx playwright show-trace ${path}`);
        } else {
          await context.tracing.stop();
        }
      }
    }
  },

  // A new page per test; the default context's initial page is left alone.
  page: async ({ context, agilelynxSession }, use, testInfo) => {
    const page: Page = await context.newPage();
    try {
      await agilelynxSession.replay(page);
      wrapGotoWithBaseUrl(page, agilelynxSession.spec.baseUrl);
      await use(page);
    } finally {
      if (failed(testInfo) && !page.isClosed()) {
        const path = testInfo.outputPath('failure.png');
        const shot = await page.screenshot({ path }).then(() => true, () => false);
        if (shot) await testInfo.attach('screenshot', { path, contentType: 'image/png' });
      }
      await page.close().catch(() => {});
    }
  },

  _agilelynxMeta: [
    async ({ agilelynxSession: s }, use, testInfo) => {
      resetCounters(s.counters);
      await use();
      const body: MetaBody = {
        project: testInfo.project.name,
        profileName: s.profileName,
        kernelBuild: s.kernelBuild,
        chromiumVersion: s.chromiumVersion,
        mode: s.mode,
        consoleErrors: s.counters.consoleErrors,
        failedRequests: s.counters.failedRequests,
      };
      await testInfo.attach('agilelynx-meta', { body: JSON.stringify(body), contentType: 'application/json' });
    },
    { auto: true },
  ],
});

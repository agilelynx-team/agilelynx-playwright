// freshStorage baseline restore (package spec §5.2, Review Focus 5). Fixture scenarios run as child
// `playwright test -c fixtures.config.ts` runs (ruling R5); the budget test drives restoreBaseline directly.
import { test, expect, chromium } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StorageState } from '../../src/client.js';
import { restoreBaseline, trackOrigins } from '../../src/storage.js';
import { startCdpBrowser, type CdpBrowser } from '../cdp-browser.js';
import { spawnPlaywright, type ChildRun } from '../child-run.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

const here = dirname(fileURLToPath(import.meta.url));
const CONFIG = join(here, 'fixtures.config.ts');

/**
 * Mean restore time budget, ms per restore over 50 restores: a regression guard, not an SLA
 * (ruling R18). Source: docs/spikes/fresh-storage.md.
 * - Local: spike mean 82.6 ms × 1.5 ≈ 124 ms, raised to a 250 ms floor.
 * - CI (`process.env.CI`), per OS from measured GitHub-hosted means (run 41089394146):
 *   ubuntu 298 ms → 900 ms; windows 651 ms → 2000 ms (about 3× each); macOS mean not in the
 *   log (unknown), it passed under 250 ms, so it keeps the local budget.
 */
const BUDGET_MS = !process.env['CI']
  ? 250
  : process.platform === 'win32'
    ? 2000
    : process.platform === 'darwin'
      ? 250
      : 900;

const SID = 'baseline-cookie-value-7f3a';

let server: Server;
let LOCAL: string;
let OTHER: string;
let fake: FakeApp;
let cdpFresh: CdpBrowser;
let cdpPopups: CdpBrowser;
let major: number;
let work: string;

function baseline(): StorageState {
  return {
    cookies: [{ name: 'sid', value: SID, domain: 'localhost', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
    origins: [{ origin: LOCAL, localStorage: [{ name: 'token', value: 'base-local' }] }],
  };
}

test.describe.configure({ timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(60_000);
  server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/popup') {
      return res.end(`<title>p</title>
        <script>document.documentElement.dataset.firstTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone</script>
        <a id="open" href="/popped" target="_blank">open</a>`);
    }
    if (req.url === '/popped') {
      return res.end('<title>popped</title><script>localStorage.setItem("popup", "1"); document.cookie = "pc=1"</script>');
    }
    res.end('<title>ok</title>ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  LOCAL = `http://localhost:${port}`;
  OTHER = `http://127.0.0.1:${port}`;
  [cdpFresh, cdpPopups] = await Promise.all([startCdpBrowser(), startCdpBrowser()]);
  const probe = await chromium.connectOverCDP(cdpFresh.endpoint);
  major = Number(probe.version().split('.')[0]);
  await probe.close();
  fake = await startFakeApp({
    profiles: [
      { id: 'p-a', name: 'qa-a', kernelMajor: major, running: false, hasBaseline: false },
      { id: 'p-b', name: 'qa-b', kernelMajor: major, running: false, hasBaseline: false },
    ],
  });
  fake.setCdpEndpoint(cdpFresh.endpoint);
  fake.setCdpEndpoint(cdpPopups.endpoint, 'p-b');
  work = mkdtempSync(join(tmpdir(), 'agilelynx-fresh-'));
});

test.afterAll(async () => {
  await fake?.close();
  await Promise.all([cdpFresh?.close(), cdpPopups?.close()]);
  if (server) await new Promise((r) => server.close(r));
  if (work) rmSync(work, { recursive: true, force: true });
});

test.beforeEach(() => {
  fake.clearRequests();
  fake.clearOverrides();
  fake.baselines.set('p-a', { storageState: baseline(), savedAt: 1 });
});

let seq = 0;
function writeSpec(profiles: string[], extra: Record<string, unknown> = {}): string {
  const path = join(work, `spec-${++seq}.env.json`);
  writeFileSync(path, JSON.stringify({ version: 1, name: 'fresh', kernelMajor: major, profiles, ...extra }));
  return path;
}

function runChild(project: string, specArg: string, extraEnv: Record<string, string> = {}): Promise<ChildRun> {
  ++seq;
  return spawnPlaywright({
    config: CONFIG,
    project,
    workers: 1,
    outDir: join(work, `out-${seq}`),
    reportFile: join(work, `report-${seq}.json`),
    env: {
      AGILELYNX_APP_DATA_DIR: fake.dir,
      AGILELYNX_ENV: specArg,
      FIXTURE_KERNEL_MAJOR: String(major),
      FIXTURE_LOCAL: LOCAL,
      FIXTURE_OTHER: OTHER,
      FIXTURE_SID: SID,
      ...extraEnv,
    },
  });
}

const baselineGets = () => fake.requests.filter((r) => r.method === 'GET' && r.path.endsWith('/baseline'));
const status = (run: ChildRun, title: string) => run.results.find((r) => r.title === title)?.status;

let freshRun: Promise<ChildRun> | undefined;
/** One child run of the `fresh` project, shared by the two scenario tests below. */
function runFresh(): Promise<ChildRun> {
  freshRun ??= runChild('fresh', writeSpec(['qa-a']));
  return freshRun;
}

test('baseline cookies and localStorage present at test start', async () => {
  const run = await runFresh();
  expect(status(run, 'baseline present at the first test'), run.out).toBe('passed');
  expect(status(run, 'baseline present after a test that changed it'), run.out).toBe('passed');
  // The baseline is fetched once per worker, never logged.
  expect(baselineGets().map((r) => r.path)).toEqual(['/profiles/p-a/baseline']);
  expect(run.out).not.toContain(SID);
  expect(run.reportText).not.toContain(SID);
});

test('other-origin localStorage and popup state cleared', async () => {
  const run = await runFresh();
  expect(status(run, 'other-origin localStorage and popup state cleared'), run.out).toBe('passed');
  expect(status(run, 'storage written by the still-open initial page is cleared'), run.out).toBe('passed');
  expect(run.code, run.out).toBe(0);
});

test('fixture first navigation and popup get the timezone, then pages close without freshStorage', async () => {
  const probe = await chromium.connectOverCDP(cdpPopups.endpoint);
  let hostTimezone: string;
  try {
    hostTimezone = await probe.contexts()[0]!.pages()[0]!.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  } finally {
    await probe.close();
  }
  const timezoneId = hostTimezone === 'Asia/Tokyo' ? 'America/New_York' : 'Asia/Tokyo';
  const run = await runChild('popups', writeSpec(['qa-b'], { timezoneId }), { FIXTURE_TIMEZONE: timezoneId });
  expect(run.code, run.out).toBe(0);
  expect(run.results.map((r) => r.status)).toEqual(['passed', 'passed']);
  expect(fake.requests.find((r) => r.path === '/profiles/p-b/start')?.body).toEqual({ headless: true, runtime: { timezoneId } });
  expect(baselineGets()).toHaveLength(0);
});

test('missing baseline error carries save command', async () => {
  fake.baselines.delete('p-a');
  // Given relative to the config directory; the hint names the resolved absolute path (ruling R14),
  // since the CLI resolves --env against its own working directory.
  const absPath = writeSpec(['qa-a']);
  const run = await runChild('fresh', relative(here, absPath));
  expect(run.code).toBe(1);
  expect(run.results.some((r) => r.status === 'passed')).toBe(false);
  expect(run.out).toContain('baseline_missing：');
  // The printed --env must name the same file, whatever form the OS gives the temp dir
  // (8.3 short names on Windows, /var vs /private/var on macOS): compare real paths.
  const m = /npx agilelynx baseline save --env ("[^"]+"|\S+) --profile qa-a/.exec(run.out);
  expect(m, run.out).not.toBeNull();
  const printed = m![1]!.replace(/^"(.*)"$/, '$1');
  expect(isAbsolute(printed)).toBe(true);
  expect(realpathSync.native(printed)).toBe(realpathSync.native(absPath));
  // The session cleanup ran: the profile was stopped after the failed fetch.
  const mine = fake.requests.filter((r) => r.path.startsWith('/profiles/p-a/'));
  expect(mine.map((r) => r.path)).toContain('/profiles/p-a/baseline');
  expect(mine.at(-1)!.path).toBe('/profiles/p-a/stop');
});

test('freshStorage is a no-op in fallback mode', async () => {
  fake.respond('POST', '/profiles/:id/start', 409, { error: { code: 'kernel_missing', message: '所需的浏览器内核未安装' } });
  // The fallback project's specs check these run layers.
  const layers = { viewport: { width: 640, height: 480 }, colorScheme: 'dark', timezoneId: 'Asia/Tokyo', locale: 'ja-JP' };
  const run = await runChild('fresh-fallback', writeSpec(['qa-a'], layers));
  expect(status(run, 'fallback page gets the Env Spec run layers natively'), run.out).toBe('passed');
  expect(status(run, 'each test gets a fresh context'), run.out).toBe('passed');
  expect(baselineGets()).toHaveLength(0);
});

test('50 sequential tests stay under budget', async () => {
  test.setTimeout(180_000);
  const cdp = await startCdpBrowser();
  const browser = await chromium.connectOverCDP(cdp.endpoint);
  try {
    const ctx = browser.contexts()[0]!;
    const initial = ctx.pages();
    const touched = new Set<string>();
    trackOrigins(ctx, touched);
    const state = baseline();
    const times: number[] = [];
    for (let i = 0; i < 50; i++) {
      const t0 = performance.now();
      await restoreBaseline(ctx, state, touched);
      times.push(performance.now() - t0);
      // A test: check the baseline, write another origin, open a popup; then the fixture closes its pages.
      const page = await ctx.newPage();
      await page.goto(`${LOCAL}/`);
      expect(await page.evaluate(() => localStorage.getItem('token'))).toBe('base-local');
      await page.goto(`${OTHER}/popup`);
      expect(await page.evaluate(() => localStorage.length)).toBe(0);
      await page.evaluate(() => localStorage.setItem('other', '1'));
      const [popup] = await Promise.all([ctx.waitForEvent('page'), page.click('#open')]);
      await popup.waitForLoadState();
      for (const p of ctx.pages()) if (!initial.includes(p)) await p.close();
    }
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    test.info().annotations.push({ type: 'mean restore ms', description: mean.toFixed(1) });
    expect(mean, `mean restore ${mean.toFixed(1)} ms`).toBeLessThan(BUDGET_MS);
  } finally {
    await browser.close().catch(() => {});
    await cdp.close();
  }
});

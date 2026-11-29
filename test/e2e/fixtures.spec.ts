// Drives child `playwright test -c fixtures.config.ts` runs against a fake app and real CDP endpoints
// (ruling R5): scenarios that need their own workers, a failing run or a crashed worker.
import { test, expect, chromium } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeApp, type FakeApp } from '../fake-app.js';
import { startCdpBrowser, type CdpBrowser } from '../cdp-browser.js';
import { spawnPlaywright, type ChildRun, type ResultInfo } from '../child-run.js';

const here = dirname(fileURLToPath(import.meta.url));
const CONFIG = join(here, 'fixtures.config.ts');

let fake: FakeApp;
let cdpA: CdpBrowser;
let cdpB: CdpBrowser;
let major: number;
let work: string;

test.describe.configure({ timeout: 120_000 });

test.beforeAll(async () => {
  test.setTimeout(60_000);
  [cdpA, cdpB] = await Promise.all([startCdpBrowser(), startCdpBrowser()]);
  const probe = await chromium.connectOverCDP(cdpA.endpoint);
  major = Number(probe.version().split('.')[0]);
  await probe.close();
  fake = await startFakeApp({
    profiles: [
      { id: 'p-a', name: 'qa-a', kernelMajor: major, running: false, hasBaseline: false },
      { id: 'p-b', name: 'qa-b', kernelMajor: major, running: false, hasBaseline: false },
      { id: 'p-x', name: 'qa-wrong', kernelMajor: major + 1, running: false, hasBaseline: false },
    ],
  });
  fake.setCdpEndpoint(cdpA.endpoint);
  fake.setCdpEndpoint(cdpB.endpoint, 'p-b');
  work = mkdtempSync(join(tmpdir(), 'agilelynx-fixtures-'));
});

test.afterAll(async () => {
  await fake?.close();
  await Promise.all([cdpA?.close(), cdpB?.close()]);
  if (work) rmSync(work, { recursive: true, force: true });
});

test.beforeEach(() => {
  fake.clearRequests();
  fake.clearOverrides();
});

let seq = 0;
function writeSpec(spec: Record<string, unknown>): string {
  const path = join(work, `spec-${++seq}.env.json`);
  writeFileSync(path, JSON.stringify({ version: 1, name: 'fixture', ...spec }));
  return path;
}

async function runChild(
  project: string,
  specPath: string,
  workers: number,
  extraEnv: Record<string, string> = {},
): Promise<ChildRun> {
  const outDir = join(work, `out-${++seq}`);
  const reportFile = join(work, `report-${seq}.json`);
  return spawnPlaywright({
    config: CONFIG,
    project,
    workers,
    outDir,
    reportFile,
    env: {
      AGILELYNX_APP_DATA_DIR: fake.dir,
      AGILELYNX_ENV: specPath,
      FIXTURE_KERNEL_MAJOR: String(major),
      ...extraEnv,
    },
  });
}

const starts = () => fake.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/start'));
const stops = () => fake.requests.filter((r) => r.method === 'POST' && r.path.endsWith('/stop'));
const ids = (rs: { path: string }[]) => rs.map((r) => r.path.split('/')[2]);
const meta = (r: ResultInfo) => {
  const a = r.attachments.find((x) => x.name === 'agilelynx-meta');
  return a?.body === undefined ? undefined : JSON.parse(Buffer.from(a.body, 'base64').toString('utf8'));
};
const baseSpec = () => ({ kernelMajor: major, profiles: ['qa-a', 'qa-b'], viewport: { width: 640, height: 480 } });

test('empty chromiumVersion from the app falls back to the browser version', async () => {
  const probe = await chromium.connectOverCDP(cdpA.endpoint);
  const version = probe.version();
  await probe.close();
  expect(version).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  fake.respond('POST', '/profiles/:id/start', 200,
    { cdpReady: true, cdpEndpoint: cdpA.endpoint, kernelBuild: 0, chromiumVersion: '', warnings: [] }, { times: 1 });
  const run = await runChild('basic', writeSpec({ ...baseSpec(), profiles: ['qa-a'] }), 1);
  expect(run.code, run.out).toBe(0);
  expect(run.results.length).toBeGreaterThan(0);
  for (const r of run.results) expect(meta(r), r.title).toMatchObject({ kernelBuild: 0, chromiumVersion: version });
});

test('an existing CDP endpoint is usable even when the diagnostic snapshot locks new starts', async () => {
  // cdpA is already live. The app's successful start is authoritative for a same-mode reconnect.
  fake.respond('GET', '/profile-access', 200, {
    schemaVersion: 1, scope: 'device_local_library', generation: 1, selectionRevision: 1,
    state: 'authorized', limit: { kind: 'limited', value: 1 }, used: 2, reserved: 0,
    canCreate: false, selectedProfileIds: ['p-b'],
    profiles: [{ id: 'p-a', selected: false, canStart: false, reason: 'profile_locked', occupied: true }],
  });
  const run = await runChild('basic', writeSpec({ ...baseSpec(), profiles: ['qa-a'] }), 1);
  expect(run.code, run.out).toBe(0);
  expect(starts()).toHaveLength(1);
  expect(run.results.length).toBeGreaterThan(0);
  for (const result of run.results) expect(meta(result), result.title).toMatchObject({ mode: 'agilelynx' });
});

test('two workers use two profiles by parallelIndex', async () => {
  const run = await runChild('basic', writeSpec(baseSpec()), 2);
  expect(run.code, run.out).toBe(0);
  expect(run.results).toHaveLength(4);
  expect(new Set(run.results.map((r) => r.parallelIndex))).toEqual(new Set([0, 1]));
  expect(ids(starts()).sort()).toEqual(['p-a', 'p-b']);
  const byIndex = new Map(run.results.map((r) => [r.parallelIndex, meta(r)?.profileName]));
  expect(byIndex.get(0)).toBe('qa-a');
  expect(byIndex.get(1)).toBe('qa-b');
  const startBody = starts()[0]!.body as Record<string, unknown>;
  expect(startBody).toEqual({ headless: true, runtime: {} });
});

test('stop called on worker teardown', async () => {
  const run = await runChild('basic', writeSpec(baseSpec()), 2);
  expect(run.code, run.out).toBe(0);
  expect(ids(stops()).sort()).toEqual(['p-a', 'p-b']);
  // Disconnect first, then stop: stop is the last request for each profile.
  for (const id of ['p-a', 'p-b']) {
    const mine = fake.requests.filter((r) => r.path.startsWith(`/profiles/${id}/`));
    expect(mine.at(-1)!.path).toBe(`/profiles/${id}/stop`);
  }
});

test('meta attachment present and has no token', async () => {
  const run = await runChild('basic', writeSpec({ ...baseSpec(), timezoneId: 'Asia/Tokyo', locale: 'ja-JP' }), 2);
  expect(run.code, run.out).toBe(0);
  expect((starts()[0]!.body as any).runtime).toEqual({ timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
  for (const r of run.results) {
    const m = meta(r);
    expect(m, r.title).toBeDefined();
    expect(Object.keys(m).sort()).toEqual(
      ['chromiumVersion', 'consoleErrors', 'failedRequests', 'kernelBuild', 'mode', 'profileName', 'project'].sort(),
    );
    expect(m).toMatchObject({ project: 'basic', mode: 'agilelynx', kernelBuild: 5, chromiumVersion: '152.0.7977.140' });
    if (r.title === 'counts console errors and failed requests') {
      // console.error plus Chromium's own "Failed to load resource" console error.
      expect(m.consoleErrors).toBeGreaterThanOrEqual(1);
      expect(m.failedRequests).toBe(1);
    } else {
      expect(m).toMatchObject({ consoleErrors: 0, failedRequests: 0 });
    }
  }
  expect(run.reportText).not.toContain(fake.token);
  expect(run.out).not.toContain(fake.token);
});

test('worker restart after crash reuses same profile', async () => {
  const run = await runChild('crash', writeSpec({ kernelMajor: major, profiles: ['qa-a'] }), 1);
  expect(run.code).toBe(1);
  const byTitle = new Map(run.results.map((r) => [r.title, r]));
  expect(byTitle.get('before crash')!.status).toBe('passed');
  expect(byTitle.get('crash the worker')!.status).not.toBe('passed');
  const after = byTitle.get('after crash')!;
  expect(after.status, run.out).toBe('passed');
  expect(after.parallelIndex).toBe(0);
  expect(after.workerIndex).toBeGreaterThan(byTitle.get('before crash')!.workerIndex);
  expect(ids(starts())).toEqual(['p-a', 'p-a']);
  expect(run.out).not.toContain('workers 数超过');
});

test('more workers than profiles fails with needed count', async () => {
  const run = await runChild('basic', writeSpec({ ...baseSpec(), profiles: ['qa-a'] }), 2);
  expect(run.code).toBe(1);
  expect(run.out).toContain('workers 数超过 Env Spec 的 profiles 数（需要至少 2 个）');
  expect(ids(starts()).every((id) => id === 'p-a')).toBe(true);
  expect(run.results.some((r) => r.status === 'passed')).toBe(true);
  expect(run.out).toContain('env_spec_invalid：');
});

test('kernel_missing hint names the major', async () => {
  fake.respond('POST', '/profiles/:id/start', 409,
    { error: { code: 'kernel_missing', message: '所需的浏览器内核未安装' } });
  const run = await runChild('basic', writeSpec(baseSpec()), 1);
  expect(run.code).toBe(1);
  expect(run.out).toContain('所需的浏览器内核未安装');
  expect(run.out).toContain(`在 Agilelynx 应用「测试场景」页的「浏览器版本」标签安装浏览器内核 M${major}`);
});

test('kernel major mismatch error', async () => {
  // Profile and Env Spec agree on a major the running kernel is not: the UA check refuses it.
  const run = await runChild('basic', writeSpec({ kernelMajor: major + 1, profiles: ['qa-wrong'] }), 1);
  expect(run.code).toBe(1);
  expect(run.out).toContain(`Chrome/${major + 1}.`);
  expect(run.results.every((r) => r.status !== 'passed')).toBe(true);
  expect(ids(starts())[0]).toBe('p-x');
  expect(ids(stops())).toContain('p-x');

  // Env Spec major differs from the Profile's: refused before start.
  fake.clearRequests();
  const run2 = await runChild('basic', writeSpec({ kernelMajor: major + 1, profiles: ['qa-a'] }), 1);
  expect(run2.code).toBe(1);
  expect(run2.out).toContain(`M${major + 1}`);
  expect(starts()).toHaveLength(0);
});

test('failure of the cdpReady retry still stops the profile', async () => {
  fake.respond('POST', '/profiles/:id/start', 500, { error: { code: 'internal', message: '启动失败' } }, { times: 1 });
  fake.respond('POST', '/profiles/:id/start', 200,
    { cdpReady: false, kernelBuild: 5, chromiumVersion: '152.0.7977.140', warnings: [] }, { times: 1 });
  const run = await runChild('basic', writeSpec({ ...baseSpec(), profiles: ['qa-a'] }), 1);
  expect(run.code).toBe(1);
  expect(run.out).toContain('启动失败');
  const lifecycle = fake.requests
    .filter((r) => r.method === 'POST' && /^\/profiles\/[^/]+\/(start|stop)$/.test(r.path))
    .map((r) => r.path.split('/')[3]);
  // start (not ready) -> stop -> start (fails) -> stop, before the next worker tries again.
  expect(lifecycle.slice(0, 4)).toEqual(['start', 'stop', 'start', 'stop']);
});

test('native use.trace wins and the warning says so', async () => {
  const warning = '检测到 use.trace：由 Playwright 原生 tracing 记录，agilelynx.trace 不生效';
  const run = await runChild('native-trace', writeSpec(baseSpec()), 2);
  expect(run.code, run.out).toBe(0);
  expect(run.out).toContain(warning);
  expect(run.out).not.toContain('无法开始 tracing');
  const traces = run.results.flatMap((r) => r.attachments.filter((a) => a.name === 'trace'));
  expect(traces).toHaveLength(run.results.length);

  fake.clearRequests();
  const plain = await runChild('basic', writeSpec(baseSpec()), 2);
  expect(plain.code, plain.out).toBe(0);
  expect(plain.out).not.toContain('use.trace');
});

test('cdpReady false triggers stop+start once', async () => {
  fake.respond('POST', '/profiles/:id/start', 200,
    { cdpReady: false, kernelBuild: 5, chromiumVersion: '152.0.7977.140', warnings: [] }, { times: 1 });
  const run = await runChild('basic', writeSpec(baseSpec()), 1);
  expect(run.code, run.out).toBe(0);
  const lifecycle = fake.requests
    .filter((r) => r.method === 'POST' && /^\/profiles\/[^/]+\/(start|stop)$/.test(r.path))
    .map((r) => r.path);
  expect(lifecycle).toEqual(['/profiles/p-a/start', '/profiles/p-a/stop', '/profiles/p-a/start', '/profiles/p-a/stop']);
});

test('browser fixture throws helpful error', async () => {
  const run = await runChild('failing', writeSpec(baseSpec()), 1);
  expect(run.code).toBe(1);
  const r = run.results.find((x) => x.title === 'browser fixture is not available')!;
  expect(r.status).toBe('failed');
  expect(r.errors.join('\n')).toContain('Profile 是持久 context，请用 `context` / `page`');
  expect(run.reportText).not.toContain(fake.token);
});

test('failure prints show-trace path', async () => {
  const run = await runChild('failing', writeSpec(baseSpec()), 1);
  expect(run.code).toBe(1);
  const m = /npx playwright show-trace (\S+trace\.zip)/.exec(run.out);
  expect(m, run.out).not.toBeNull();
  expect(existsSync(m![1]!)).toBe(true);
  const r = run.results.find((x) => x.title === 'failing test keeps a trace')!;
  expect(r.status).toBe('failed');
  const names = r.attachments.map((a) => a.name);
  expect(names).toEqual(expect.arrayContaining(['trace', 'screenshot', 'agilelynx-meta']));
  const shot = r.attachments.find((a) => a.name === 'screenshot')!;
  expect(existsSync(shot.path!)).toBe(true);

  // A lost connection must not replace the test's own failure with a tracing error.
  const lost = run.results.find((x) => x.title === 'connection lost during a failing test')!;
  expect(lost.status).toBe('failed');
  expect(lost.errors.join('\n')).toContain('real failure');
  expect(lost.errors.join('\n')).not.toMatch(/tracing/i);
});

const WARNING = '未使用 Agilelynx：浏览器版本与档案未钉住';
const fbSpec = () => ({ ...baseSpec(), colorScheme: 'dark', timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });

test('no app + fallback=playwright runs with warning', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'agilelynx-empty-'));
  try {
    const run = await runChild('fallback', writeSpec(fbSpec()), 1, { AGILELYNX_APP_DATA_DIR: empty });
    expect(run.code, run.out).toBe(1); // only the browser fixture test fails, on purpose
    const byTitle = new Map(run.results.map((r) => [r.title, r]));
    expect(byTitle.get('fallback page gets the Env Spec run layers natively')!.status, run.out).toBe('passed');
    expect(byTitle.get('each test gets a fresh context')!.status, run.out).toBe('passed');
    expect(byTitle.get('browser fixture still throws browser_unavailable')!.errors.join('\n')).toContain('Profile 是持久 context');
    expect(run.out.split(WARNING).length - 1).toBe(1);
    const m = meta(byTitle.get('fallback page gets the Env Spec run layers natively')!);
    expect(m).toMatchObject({ mode: 'fallback', project: 'fallback' });
    expect(m.profileName ?? null).toBeNull();
    expect(starts()).toHaveLength(0);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test('kernel_missing falls back', async () => {
  fake.respond('POST', '/profiles/:id/start', 409,
    { error: { code: 'kernel_missing', message: '所需的浏览器内核未安装' } });
  const run = await runChild('fallback', writeSpec(fbSpec()), 1);
  expect(run.out).toContain(WARNING);
  expect(run.results.filter((r) => r.status === 'passed')).toHaveLength(2);
  expect(stops().every((r) => r.path.includes('/p-a/'))).toBe(true);
});

test('ticket_unavailable never falls back', async () => {
  fake.respond('POST', '/profiles/:id/start', 402,
    { error: { code: 'ticket_unavailable', message: '取不到授权票', reason: 'payment_required' } });
  const run = await runChild('fallback', writeSpec(fbSpec()), 1);
  expect(run.code).toBe(1);
  expect(run.out).toContain('取不到授权票');
  expect(run.out).not.toContain(WARNING);
  expect(run.results.some((r) => r.status === 'passed')).toBe(false);
});

test('profile_busy never falls back', async () => {
  fake.respond('POST', '/profiles/:id/start', 409, { error: { code: 'profile_busy', message: '档案正忙' } });
  const run = await runChild('fallback', writeSpec(fbSpec()), 1);
  expect(run.code).toBe(1);
  expect(run.out).not.toContain(WARNING);
  expect(run.results.some((r) => r.status === 'passed')).toBe(false);
});

/** Playwright's browser cache root, so a child with another HOME still finds the browsers. */
function browsersPath(): string {
  let d = chromium.executablePath();
  while (!/^chromium-\d+$/.test(basename(d))) {
    const up = dirname(d);
    if (up === d) throw new Error(`no chromium-<rev> directory above ${chromium.executablePath()}`);
    d = up;
  }
  return dirname(d);
}

test('unsupported platform + fallback=playwright runs headless with warning', async () => {
  // The child pretends to be Linux (setPlatformForTesting) with AGILELYNX_APP_DATA_DIR unset. A
  // decoy: the real per-OS default directories (under a temp HOME / APPDATA) point at the fake
  // app, so if the platform seam did not reach the session it would start a Profile instead.
  const home = mkdtempSync(join(tmpdir(), 'agilelynx-home-'));
  try {
    const appData = join(home, 'AppData', 'Roaming');
    for (const d of [join(home, 'Library', 'Application Support', 'dev.agilelynx.desktop'), join(appData, 'dev.agilelynx.desktop')]) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'api_port'), String(fake.port));
      writeFileSync(join(d, 'api_token'), fake.token);
    }
    const run = await runChild('fallback-platform', writeSpec(fbSpec()), 1, {
      AGILELYNX_APP_DATA_DIR: '',
      HOME: home,
      USERPROFILE: home,
      APPDATA: appData,
      PLAYWRIGHT_BROWSERS_PATH: browsersPath(),
    });
    expect(run.code, run.out).toBe(0);
    expect(run.results).toHaveLength(1);
    expect(run.results[0]!.status, run.out).toBe('passed');
    expect(run.out.split(WARNING).length - 1).toBe(1);
    expect(run.out).not.toContain('unsupported_platform：');
    expect(meta(run.results[0]!)).toMatchObject({ mode: 'fallback', project: 'fallback-platform' });
    expect(fake.requests).toHaveLength(0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('fallback=error throws app_not_running with hint', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'agilelynx-empty-'));
  try {
    const run = await runChild('basic', writeSpec(baseSpec()), 1, { AGILELYNX_APP_DATA_DIR: empty });
    expect(run.code).toBe(1);
    expect(run.out).not.toContain(WARNING);
    expect(run.out).toContain('app_not_running：');
    expect(run.results.some((r) => r.status === 'passed')).toBe(false);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

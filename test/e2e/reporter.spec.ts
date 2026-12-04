// Reporter scenarios: child `playwright test` runs with the package reporter against a fake app (ruling R5).
import { test, expect, chromium } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Signal } from '../../src/client.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';
import { startCdpBrowser, type CdpBrowser } from '../cdp-browser.js';
import { spawnPlaywright, type ChildRun } from '../child-run.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(here, 'fixtures.config.ts');
const MULTI = join(here, 'reporter.config.ts');
const REPORT = { AGILELYNX_TEST_REPORTER: '1' };
const PROTECT = { ...REPORT, AGILELYNX_CHECKPOINT_RUN: '{"kind":"protected","authorization":"fullProfile"}' };
const NOT_REGISTERED = '未登记本次运行';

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
    ],
  });
  fake.setCdpEndpoint(cdpA.endpoint);
  fake.setCdpEndpoint(cdpB.endpoint, 'p-b');
  work = mkdtempSync(join(tmpdir(), 'agilelynx-reporter-e2e-'));
});

test.afterAll(async () => {
  await fake?.close();
  await Promise.all([cdpA?.close(), cdpB?.close()]);
  if (work) rmSync(work, { recursive: true, force: true });
});

test.beforeEach(() => {
  fake.clearRequests();
  fake.clearOverrides();
  fake.runs.clear();
});

let seq = 0;
const baseSpec = () => ({ kernelMajor: major, profiles: ['qa-a', 'qa-b'], viewport: { width: 640, height: 480 } });
function writeSpec(spec: Record<string, unknown>): string {
  const path = join(work, `spec-${++seq}.env.json`);
  writeFileSync(path, JSON.stringify({ version: 1, name: 'reporter', ...spec }));
  return path;
}

function runChild(
  config: string,
  project: string | undefined,
  specPath: string,
  workers: number,
  extraEnv: Record<string, string> = {},
): Promise<ChildRun> {
  const n = ++seq;
  return spawnPlaywright({
    config,
    ...(project === undefined ? {} : { project }),
    workers,
    outDir: join(work, `out-${n}`),
    reportFile: join(work, `report-${n}.json`),
    env: { AGILELYNX_APP_DATA_DIR: fake.dir, AGILELYNX_ENV: specPath, FIXTURE_KERNEL_MAJOR: String(major), ...extraEnv },
  });
}

const theRun = () => {
  expect(fake.runs.size).toBe(1);
  return [...fake.runs.values()][0]!;
};
const signalsOf = () => [...theRun().signals.values()].sort((a, b) => a.seq - b.seq);

test('explicit protection against API2 produces zero registrations and starts', async () => {
  const result = await runChild(FIXTURES, 'fallback', writeSpec(baseSpec()), 1, PROTECT);
  expect(result.code, result.out).toBe(1);
  expect(fake.requests.filter(({ method }) => method === 'POST').map(({ path }) => path)).toEqual([]);
});

for (const outcome of ['ready', 'rejected', 'discovery-changed'] as const) test(`A5 worker barrier with ${outcome} preparation`, async () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const context = { accountContextId: uuid(1), personalWorkspaceId: uuid(2), accountId: uuid(3) };
  const profileIds = [uuid(4), uuid(5)];
  const prefix = `/workspaces/${context.personalWorkspaceId}`;
  const runId = uuid(6);
  const runPath = `${prefix}/runs/${runId}`;
  const readyProfiles = profileIds.map((profileId, index) => ({ profileId, source: 'current', generationId: uuid(20 + index), automaticUntil: 2000000000 }));
  const view = { runId, decision: 'protected', profiles: readyProfiles };
  fake.respond('GET', '/status', 200, { version: '0.1.0', apiVersion: 3 });
  fake.respond('GET', '/context', 200, context);
  fake.respond('GET', `${prefix}/profiles`, 200, { items: profileIds.map((id, index) => ({ id,
    name: ['qa-a', 'qa-b'][index], kernelMajor: major, running: false, hasBaseline: false })), nextCursor: null });
  fake.respond('GET', `${prefix}/run-checkpoint-protection`, 200, { version: 'checkpoint-run-v1' });
  fake.respond('POST', `${prefix}/run-checkpoint-protection`, 202, { ...view, status: 'preparing',
    profiles: profileIds.map((profileId) => ({ profileId, source: 'current' })) });
  const polling = fake.holdResponse('GET', `${runPath}/checkpoint-protection`);
  for (const [slot, profileId] of profileIds.entries()) {
    fake.respond('POST', `${prefix}/profiles/${profileId}/start`, 200, {
      cdpReady: true, cdpEndpoint: `http://${new URL(slot === 0 ? cdpA.endpoint : cdpB.endpoint).host}`,
      kernelBuild: 5, chromiumVersion: `${major}.0`, warnings: [],
      instanceId: uuid(30 + slot), claimId: uuid(40 + slot), profileId, profileUsageId: null, stateRevision: null,
    });
    fake.respond('POST', `${prefix}/profiles/${profileId}/stop`, 200, { stopped: true, operationId: null, syncState: 'ready' });
  }
  fake.respond('PATCH', runPath, 204);
  fake.respond('POST', `${runPath}/signals`, 204);
  const child = runChild(FIXTURES, 'basic', writeSpec({ ...baseSpec(), profiles: ['qa-a', 'qa-b', 'qa-unused'] }), 2, PROTECT);
  const poll = await Promise.race([polling, child.then(({ out }) => { throw new Error(`No checkpoint status poll: ${out}`); })]);
  try {
    expect(fake.requests.some(({ path }) => path.endsWith('/start'))).toBe(false);
  } finally {
    if (outcome === 'discovery-changed') fake.rotateToken();
    poll.reply(200, outcome === 'rejected' ? { ...view, status: 'rejected', terminal: 'failed',
      error: { code: 'checkpoint_kernel_missing', message: 'The exact browser build is missing.' } } : { ...view, status: 'ready' });
  }
  const result = await child;
  expect(result.code, result.out).toBe(outcome === 'ready' ? 0 : 1);
  const admitted = fake.requests.find(({ method, path }) => method === 'POST' && path === `${prefix}/run-checkpoint-protection`)!;
  expect(admitted.body).toMatchObject({ kind: 'protected', authorization: 'fullProfile',
    profiles: profileIds.map((profileId) => ({ profileId, start: { kind: 'current' } })),
    run: { projects: [{ project: 'basic', profiles: ['qa-a', 'qa-b'] }] } });
  const starts = fake.requests.filter(({ path }) => path.endsWith('/start'));
  if (outcome !== 'ready') {
    expect(starts).toHaveLength(0);
    expect(fake.requests.some(({ method, path }) => method === 'POST' && path === `${prefix}/runs`)).toBe(false);
    const terminal = fake.requests.filter(({ method, path }) => method === 'PATCH' && path === runPath);
    expect(terminal.map(({ body }) => body)).toEqual(outcome === 'rejected' ? [expect.objectContaining({ status: 'interrupted' })] : []);
    return;
  }
  expect(starts).toHaveLength(2);
  for (const [parallelIndex, profileId] of profileIds.entries()) {
    expect(starts.find(({ path }) => path === `${prefix}/profiles/${profileId}/start`)?.body).toMatchObject({
      runId, project: 'basic', parallelIndex, checkpointProtection: 'checkpoint-run-v1',
    });
  }
  expect(fake.requests.filter(({ path }) => path.endsWith('/stop'))).toHaveLength(2);
  expect(fake.requests.filter(({ method, path }) => method === 'PATCH' && path === runPath).at(-1)?.body).toMatchObject({ status: 'passed' });
});

test('an explicitly confirmed ordinary API2 attempt registers a fresh run before any unmarked start', async () => {
  const runId = '00000000-0000-4000-8000-000000000027';
  fake.respond('POST', '/runs', 201, { id: runId });
  fake.respond('PATCH', `/runs/${runId}`, 204);
  fake.respond('POST', `/runs/${runId}/signals`, 204);
  const spec = writeSpec(baseSpec());
  expect((await runChild(FIXTURES, 'basic', spec, 2, PROTECT)).code).toBe(1);
  expect(fake.requests.filter(({ method }) => method === 'POST').map(({ path }) => path)).toEqual([]);
  fake.clearRequests();
  const confirmed = { ...REPORT,
    AGILELYNX_CHECKPOINT_RUN: '{"kind":"ordinary","confirmation":"continueWithoutProtection","after":"protection"}' };
  const result = await runChild(FIXTURES, 'basic', spec, 2, confirmed);
  expect(result.code, result.out).toBe(0);
  const posts = fake.requests.filter(({ method }) => method === 'POST');
  expect(posts[0]?.path).toBe('/runs');
  expect(posts.filter(({ path }) => path.endsWith('/start'))).toHaveLength(2);
  expect(posts.filter(({ path }) => path.endsWith('/start')).every(({ body }) =>
    typeof body === 'object' && body !== null && !Object.hasOwn(body, 'checkpointProtection'))).toBe(true);
  expect(result.out).toContain('已明确选择不带存档保护或指定起点继续');
});

test('an opted-in worker without the reporter refuses to start', async () => {
  const result = await runChild(FIXTURES, 'basic', writeSpec(baseSpec()), 1,
    { AGILELYNX_TEST_REPORTER: '', AGILELYNX_CHECKPOINT_RUN: PROTECT.AGILELYNX_CHECKPOINT_RUN });
  expect(result.code, result.out).toBe(1);
  expect(fake.requests.filter(({ method }) => method === 'POST').map(({ path }) => path)).toEqual([]);
});

test('run registered with project env spec', async () => {
  const spec = writeSpec(baseSpec());
  const run = await runChild(FIXTURES, 'basic', spec, 2, REPORT);
  expect(run.code, run.out).toBe(0);
  const r = theRun();
  expect(r.body).toMatchObject({
    workers: 2,
    projects: [{
      project: 'basic', envSpecPath: spec, kernelMajor: major, profiles: ['qa-a', 'qa-b'], mode: 'agilelynx',
      envSpec: { version: 1, name: 'reporter', kernelMajor: major },
    }],
  });
  expect((r.body as any).playwrightVersion).toMatch(/^\d+\.\d+/);
  expect((r.body as any).packageVersion).toMatch(/^\d+\.\d+/);
  const last = r.patches.at(-1) as any;
  expect(last).toMatchObject({ status: 'passed', totals: { passed: 4, failed: 0, flaky: 0, skipped: 0 } });
  expect(typeof last.endedAt).toBe('number');
  // The first meta of the project patches the kernel info.
  expect(r.patches).toContainEqual({
    projects: [{ project: 'basic', kernelBuild: 5, chromiumVersion: '152.0.7977.140', mode: 'agilelynx' }],
  });
});

test('signals carry parallelIndex and profileName', async () => {
  const run = await runChild(FIXTURES, 'basic', writeSpec(baseSpec()), 2, REPORT);
  expect(run.code, run.out).toBe(0);
  const signals: Signal[] = signalsOf();
  expect(signals).toHaveLength(4);
  expect(signals.map((s) => s.seq)).toEqual([0, 1, 2, 3]);
  const names = new Map([[0, 'qa-a'], [1, 'qa-b']]);
  for (const s of signals) {
    expect(s).toMatchObject({ project: 'basic', status: 'passed', expectedStatus: 'passed', retry: 0, errorMessage: null });
    expect(s.profileName).toBe(names.get(s.parallelIndex!));
    expect(s.attachments?.some((a) => a.name === 'agilelynx-meta')).toBe(false);
    expect(s.file).toBe('projects/basic/basic.spec.ts');
  }
  expect(new Set(signals.map((s) => s.parallelIndex))).toEqual(new Set([0, 1]));
  const counting = signals.find((s) => s.titlePath!.at(-1) === 'counts console errors and failed requests')!;
  expect(counting.consoleErrors).toBeGreaterThanOrEqual(1);
  expect(counting.failedRequests).toBe(1);
});

test('failed test carries error message and trace path, not content', async () => {
  const run = await runChild(FIXTURES, 'failing', writeSpec(baseSpec()), 1, REPORT);
  expect(run.code).toBe(1);
  const failed = signalsOf().find((s) => s.titlePath!.at(-1) === 'failing test keeps a trace')!;
  expect(failed.status).toBe('failed');
  expect(failed.errorMessage).toContain('toBe');
  const trace = failed.attachments!.find((a) => a.name === 'trace')!;
  expect(trace.path).toMatch(/trace.*\.zip$/);
  expect(Object.keys(trace).sort()).toEqual(['contentType', 'name', 'path']);
  expect((theRun().patches.at(-1) as any).status).toBe('failed');
});

test('fallback project patched to mode fallback', async () => {
  fake.respond('POST', '/profiles/:id/start', 409, { error: { code: 'kernel_missing', message: '所需的浏览器内核未安装' } });
  const spec = writeSpec({ ...baseSpec(), colorScheme: 'dark', timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
  const run = await runChild(FIXTURES, 'fallback', spec, 1, REPORT);
  expect(run.out).not.toContain(NOT_REGISTERED);
  const r = theRun();
  expect((r.body as any).projects[0]).toMatchObject({ project: 'fallback', mode: 'agilelynx' });
  expect(r.patches).toContainEqual({
    projects: [{ project: 'fallback', chromiumVersion: expect.any(String), mode: 'fallback' }],
  });
  const s = signalsOf();
  expect(s.length).toBeGreaterThan(0);
  expect(s.every((x) => x.profileName === null || x.profileName === undefined)).toBe(true);
});

test('multi-project config registers both projects', async () => {
  const run = await runChild(MULTI, undefined, writeSpec({ ...baseSpec(), profiles: ['qa-a'] }), 1);
  expect(run.code, run.out).toBe(0);
  const r = theRun();
  expect((r.body as any).projects.map((p: any) => p.project)).toEqual(['one', 'two']);
  const bySignalProject = new Set(signalsOf().map((s) => s.project));
  expect(bySignalProject).toEqual(new Set(['one', 'two'])); // `plain` is not registered, so it reports nothing
  expect(r.patches.filter((p: any) => p.projects).map((p: any) => p.projects[0].project).sort()).toEqual(['one', 'two']);
});

test('invalid env spec reported by the app: one warning with the message', async () => {
  fake.respond('POST', '/runs', 422, { error: { code: 'env_spec_invalid', message: '项目 basic 的 Env Spec 无效：profiles 为空' } });
  const run = await runChild(FIXTURES, 'basic', writeSpec(baseSpec()), 1, REPORT);
  const lines = run.out.split('\n').filter((l) => l.includes(NOT_REGISTERED));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('profiles 为空');
  expect(fake.requests.some((r) => r.path.endsWith('/signals'))).toBe(false);
});

test('app down: one warning, same exit code', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'agilelynx-empty-'));
  try {
    const spec = writeSpec(baseSpec());
    const plain = await runChild(FIXTURES, 'failing', spec, 1, { AGILELYNX_APP_DATA_DIR: empty });
    const withReporter = await runChild(FIXTURES, 'failing', spec, 1, { AGILELYNX_APP_DATA_DIR: empty, ...REPORT });
    expect(plain.code).toBe(1);
    expect(withReporter.code).toBe(plain.code);
    expect(plain.out).not.toContain(NOT_REGISTERED);
    const lines = withReporter.out.split('\n').filter((l) => l.includes(NOT_REGISTERED));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[agilelynx\] 未登记本次运行：/);
    expect(withReporter.results.map((r) => r.status)).toEqual(plain.results.map((r) => r.status));
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test('app answering errors mid-run: exit code unchanged', async () => {
  const spec = writeSpec(baseSpec());
  const plain = await runChild(FIXTURES, 'failing', spec, 1);
  fake.respond('POST', /\/runs\/[^/]+\/signals$/, 500, { error: { code: 'internal', message: 'x' } });
  fake.respond('PATCH', /\/runs\/[^/]+$/, 500, { error: { code: 'internal', message: 'x' } });
  const withReporter = await runChild(FIXTURES, 'failing', spec, 1, REPORT);
  expect(withReporter.code).toBe(plain.code);
});

test('API2 reporter preserves a passed run when the app denies an in-flight signal after token rotation', async () => {
  const signals = fake.holdResponse('POST', '/runs/:id/signals');
  const child = runChild(FIXTURES, 'basic', writeSpec(baseSpec()), 1, REPORT);
  const held = await Promise.race([
    signals,
    child.then((run) => { throw new Error(`Child exited before reporting signals: ${run.out}`); }),
  ]);

  // A synthetic business denial tests the old transport without prescribing a new app error code.
  const denied = { error: { code: 'fixture_only_scope_denied', message: '当前主体不允许该请求' } };
  fake.rotateToken();
  fake.respond('POST', '/runs/:id/signals', 403, denied);
  fake.respond('PATCH', '/runs/:id', 403, denied);
  held.reply(403, denied);

  const run = await child;
  expect(run.code, run.out).toBe(0);
  expect(run.out).toContain('上报用例信号失败');
  expect(run.results.map((result) => result.status)).toEqual(['passed', 'passed', 'passed', 'passed']);
  const sent = fake.requests.filter((r) => r.path === held.request.path);
  const firstSignal = sent.filter(({ body }) => (body as { signals: Signal[] }).signals.some(({ seq }) => seq === 0));
  expect(firstSignal).toHaveLength(1);
  expect(theRun().signals.size).toBe(0);
});

test('API3 team reporter associates two workers with actual usage and registers approved trace paths after signals', async () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const context = { accountContextId: uuid(1), personalWorkspaceId: uuid(2), accountId: uuid(3) };
  const workspaceId = uuid(4);
  const groupId = uuid(5);
  const profiles = [uuid(6), uuid(7)];
  const usages = [uuid(16), uuid(17)];
  const runId = uuid(20);
  const approveId = uuid(21);
  const scope = `/workspaces/${workspaceId}/groups/${groupId}`;
  const runPath = `${scope}/runs/${runId}`;
  fake.respond('GET', '/status', 200, { version: '0.1.0', apiVersion: 3, capabilities: ['team-workspaces-v1'] });
  fake.respond('GET', '/context', 200, context);
  fake.respond('GET', `${scope}/profiles`, 200, {
    items: profiles.map((id) => ({
      id, name: 'same-name', kernelMajor: major, running: false, hasBaseline: false,
      workspaceId, groupId, stateRevision: '8', baselineRevision: null, syncState: 'ready', occupiedBy: null,
    })),
    nextCursor: null,
  });
  for (const [slot, profileId] of profiles.entries()) {
    const instanceId = uuid(30 + slot);
    const claimId = uuid(40 + slot);
    fake.respond('POST', `${scope}/profiles/${profileId}/start`, 200, {
      cdpReady: true, cdpEndpoint: `http://${new URL(slot === 0 ? cdpA.endpoint : cdpB.endpoint).host}`,
      kernelBuild: 5, chromiumVersion: `${major}.0`, warnings: [],
      instanceId, claimId, profileId, profileUsageId: usages[slot], stateRevision: '8',
    });
    fake.respond('POST', `${scope}/profiles/${profileId}/stop`, 200, {
      stopped: false, operationId: null, syncState: 'retained',
    });
  }
  const registration = fake.holdResponse('POST', `${scope}/runs`);
  fake.respond('PATCH', runPath, 204);
  fake.respond('POST', `${runPath}/signals`, 204);
  fake.respond('POST', `${runPath}/attachments/register`, 403, { error: { code: 'team_permission_denied', message: 'denied' } });

  const spec = writeSpec({ ...baseSpec(), version: 2, workspaceId, groupId, profiles: profiles.map((id) => ({ id })) });
  const child = runChild(FIXTURES, 'native-trace', spec, 2, REPORT);
  const held = await Promise.race([
    registration,
    child.then((result) => { throw new Error(`Child exited before run registration: ${result.out}`); }),
  ]);
  try {
    // Playwright does not await reporter.onBegin. Force a worker to negotiate before registration replies.
    await expect.poll(() => fake.requests.filter((req) => req.path === '/status').length).toBeGreaterThan(1);
  } finally {
    held.reply(201, { id: runId, approvedRoots: [{ approvedRootId: approveId, kind: 'root', path: work }] });
  }
  const run = await child;
  expect(run.code, run.out).toBe(0);
  const scoped = fake.requests.filter((req) => req.path.startsWith(scope));
  expect(scoped.every((req) => req.headers['x-agilelynx-context'] === context.accountContextId)).toBe(true);
  const create = scoped.find((req) => req.path === `${scope}/runs`)!;
  const project = (create.body as { projects: Record<string, unknown>[] }).projects[0]!;
  expect(project).toMatchObject({ project: 'native-trace', mode: 'agilelynx', envSpec: { version: 2 } });
  expect(project).not.toHaveProperty('envSpecPath');
  for (const [slot, id] of profiles.entries()) {
    const start = scoped.find((req) => req.path === `${scope}/profiles/${id}/start`)!;
    const stop = scoped.find((req) => req.path === `${scope}/profiles/${id}/stop`)!;
    expect(start.body).toMatchObject({ runId, project: 'native-trace', parallelIndex: slot });
    expect(stop.body).toEqual({ instanceId: uuid(30 + slot), claimId: uuid(40 + slot) });
  }
  const batches = scoped.filter((req) => req.path === `${runPath}/signals`);
  const signals = batches.flatMap((req) =>
    (req.body as { signals: (Signal & { profileUsageId: string; attachments: { attachmentId: string }[] })[] }).signals);
  expect(signals).toHaveLength(4);
  expect(new Set(signals.map((signal) => signal.profileUsageId))).toEqual(new Set(usages));
  for (const signal of signals) {
    expect(signal.profileUsageId).toBe(usages[signal.parallelIndex!]);
    expect(signal.attachments[0]).toMatchObject({ mediaType: 'application/zip' });
    expect(signal.attachments[0]).not.toHaveProperty('path');
  }
  const registrations = scoped.filter((req) => req.path === `${runPath}/attachments/register`);
  expect(registrations).toHaveLength(4);
  for (const req of registrations) {
    const body = req.body as { signalSeq: number; attachmentId: string; path: string; approvedRootId: string };
    expect(body.approvedRootId).toBe(approveId);
    expect(body.path.startsWith(work)).toBe(true);
    expect(signals.find((signal) => signal.seq === body.signalSeq)?.attachments[0]?.attachmentId).toBe(body.attachmentId);
    expect(scoped.indexOf(req)).toBeGreaterThan(scoped.indexOf(batches[0]!));
  }
  expect(run.out).toContain('登记测试附件失败');
});

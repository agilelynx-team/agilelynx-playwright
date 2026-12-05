import { test, expect, chromium } from '@playwright/test';
import type { FullConfig, JSONReport, JSONReportSuite, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import type { Signal } from '../../src/client.js';
import AgilelynxReporter from '../../src/reporter.js';
import { spawnPlaywright } from '../child-run.js';
import { startCdpBrowser, type CdpBrowser } from '../cdp-browser.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

type SignalWithWorker = Signal & { workerIndex?: number };
type Scenario = 'retries' | 'single' | 'custom' | 'ambiguous' | 'file-trace';
type Probe = 'ready' | 'unsupported';
type RecordedTrace = { signalSeq: number; body: unknown; confirmedSignal: SignalWithWorker | undefined };
type Timeline = { event: string; time: number }[];
type FixtureOptions = { capability?: Probe; acceptSignals?: boolean; holdPut?: boolean };

const config = join(dirname(fileURLToPath(import.meta.url)), 'projects/raw-trace-reporter/playwright.config.ts');
const sourceHeaders = { 'cache-control': 'no-store', 'content-type': 'application/json' };
const { yauzl } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
const runnerVersion: string = createRequire(import.meta.url)('playwright/package.json').version;
const shortenedEndMs = 650;

// The child must witness the cancellation while its Playwright reporter process is still alive.
// A socket closed only by process exit cannot release this gate before the witness times out.
const exitReporterSource = `
const { existsSync, writeFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
module.exports = class ExitWitnessReporter {
  async onExit() {
    const deadline = performance.now() + 2000;
    while (performance.now() < deadline) {
      if (existsSync(process.env.RAW_TRACE_EXIT_GATE)) {
        writeFileSync(process.env.RAW_TRACE_EXIT_GATE + '.witnessed', 'closed before exit');
        return;
      }
      await delay(15);
    }
  }
};`;

const browsers: CdpBrowser[] = [];
let kernelMajor: number;

test.describe.configure({ timeout: 90_000 });

test.beforeAll(async () => {
  browsers.push(await startCdpBrowser());
  browsers.push(await startCdpBrowser());
  const probe = await chromium.connectOverCDP(browsers[0]!.endpoint);
  kernelMajor = Number(probe.version().split('.')[0]);
  await probe.close();
});

test.afterAll(async () => {
  await Promise.all(browsers.map(browser => browser.close()));
});

function jsonSpecs(suite: JSONReportSuite): JSONReportSuite['specs'] {
  return [...suite.specs, ...(suite.suites ?? []).flatMap(jsonSpecs)];
}

async function runnerHeader(zipBytes: Buffer): Promise<unknown> {
  const zip = await yauzl.fromBufferPromise(zipBytes, { lazyEntries: true });
  for await (const entry of zip.eachEntry()) {
    if (entry.fileName !== 'test.trace') continue;
    const events = await buffer(await zip.openReadStreamPromise(entry));
    return JSON.parse(events.toString('utf8').split('\n', 1)[0]!);
  }
  throw new Error('Expected a native Playwright test.trace entry');
}

async function runFixture(apiVersion: 2 | 3, scenario: Scenario, options: FixtureOptions = {}) {
  const { capability = 'ready', acceptSignals = true, holdPut = false } = options;
  const work = await mkdtemp(join(tmpdir(), 'agilelynx-raw-trace-e2e-'));
  let app: FakeApp | undefined;
  try {
    const profiles = ['raw-trace-a', 'raw-trace-b'].map(name => ({
      id: randomUUID(), name, kernelMajor, running: false, hasBaseline: false,
    }));
    const context = { accountContextId: randomUUID(), personalWorkspaceId: randomUUID(), accountId: randomUUID() };
    const prefix = apiVersion === 3 ? `/workspaces/${context.personalWorkspaceId}` : '';
    const runId = randomUUID();
    const runPath = `${prefix}/runs/${runId}`;
    const probePath = `${prefix}/raw-trace-sources`;
    const tracePath = `${runPath}/raw-trace-sources`;
    const signals: SignalWithWorker[] = [];
    const confirmed = new Map<number, SignalWithWorker>();
    const traces: RecordedTrace[] = [];
    const timeline: Timeline = [];
    const record = (event: string) => timeline.push({ event, time: performance.now() });
    const exitReporter = join(work, 'exit-witness.cjs');
    const exitGate = join(work, 'cancelled-put');
    if (holdPut) await writeFile(exitReporter, exitReporterSource);
    app = await startFakeApp({ apiVersion, profiles, runId: () => runId });
    if (apiVersion === 3) {
      app.respond('GET', '/context', 200, context);
      app.respond('GET', `${prefix}/profiles`, 200, { items: profiles, nextCursor: null });
      app.respond('POST', `${prefix}/runs`, 201, { id: runId, approvedRoots: [] });
      app.respond('PATCH', runPath, 204);
    }
    if (holdPut) app.intercept('PATCH', runPath, (req, res) => {
      if ((req.body as { status?: string }).status) res.once('finish', () => record('final-patch-confirmed'));
      res.writeHead(204).end();
    });
    for (const [slot, profile] of profiles.entries()) {
      const { endpoint } = browsers[slot]!;
      if (apiVersion === 2) {
        app.setCdpEndpoint(endpoint, profile.id);
      } else {
        const profilePath = `${prefix}/profiles/${profile.id}`;
        app.respond('POST', `${profilePath}/start`, 200, {
          cdpReady: true, cdpEndpoint: `http://${new URL(endpoint).host}`, kernelBuild: 5,
          chromiumVersion: `${kernelMajor}.0`, warnings: [], instanceId: randomUUID(), claimId: randomUUID(),
          profileId: profile.id, profileUsageId: null, stateRevision: null,
        });
        app.respond('POST', `${profilePath}/stop`, 200, { stopped: true, operationId: null, syncState: 'ready' });
      }
    }
    app.intercept('GET', probePath, (_, res) => {
      const version = capability === 'ready' ? 'raw-trace-source-v1' : 'unknown';
      res.writeHead(200, sourceHeaders).end(JSON.stringify({ version }));
    });
    app.intercept('POST', `${runPath}/signals`, (req, res) => {
      const batch = (req.body as { signals: SignalWithWorker[] }).signals;
      signals.push(...batch);
      setTimeout(() => {
        if (acceptSignals) {
          for (const signal of batch) confirmed.set(signal.seq, signal);
          record('signal-confirmed');
          res.writeHead(204).end();
        } else {
          res.writeHead(409, { 'content-type': 'application/json' }).end(JSON.stringify({
            error: { code: 'fixture_signal_rejected', message: 'Synthetic signal rejection' },
          }));
        }
      }, 100);
    });
    app.intercept('PUT', `${tracePath}/:seq`, (req, res) => {
      const signalSeq = Number(req.path.split('/').at(-1));
      traces.push({ signalSeq, body: req.body, confirmedSignal: confirmed.get(signalSeq) });
      if (holdPut) {
        record('put-arrived');
        res.once('close', () => {
          if (res.writableFinished) return;
          record('put-aborted');
          writeFileSync(exitGate, '');
        });
        return;
      }
      res.writeHead(201, sourceHeaders).end(JSON.stringify({ signalSeq }));
    });
    const envSpec = join(work, 'test.env.json');
    const workers = scenario === 'retries' ? 2 : 1;
    await writeFile(envSpec, JSON.stringify({
      version: 1, name: 'raw-trace-e2e', kernelMajor, profiles: profiles.slice(0, workers).map(profile => profile.name),
    }));
    const result = await spawnPlaywright({
      config, workers, outDir: join(work, 'out'), reportFile: join(work, 'report.json'),
      env: { AGILELYNX_ENV: envSpec, AGILELYNX_APP_DATA_DIR: app.dir, AGILELYNX_FAILURE_CAPTURE_GRANT: '', RAW_TRACE_FIXTURE: scenario,
        RAW_TRACE_END_TIMEOUT_MS: holdPut ? String(shortenedEndMs) : '',
        RAW_TRACE_EXIT_REPORTER: holdPut ? exitReporter : '', RAW_TRACE_EXIT_GATE: holdPut ? exitGate : '' },
    });
    record('child-exited');
    const exitWitness = holdPut ? await readFile(`${exitGate}.witnessed`, 'utf8').catch(() => undefined) : undefined;
    const report: JSONReport = JSON.parse(result.reportText);
    const attempts = report.suites.flatMap(jsonSpecs).flatMap(spec => spec.tests.flatMap(testCase => testCase.results.map(attempt => ({
      ...attempt, testId: spec.id, title: spec.title, project: testCase.projectName, expectedStatus: testCase.expectedStatus,
    }))));
    const traceFiles = await Promise.all(attempts.map(async attempt => ({
      ...attempt,
      traces: await Promise.all(attempt.attachments.filter(({ name, path }) => name === 'trace' && path).map(({ path }) => readFile(path!))),
    })));
    const rawRequests = app.requests.filter(({ path }) => path.includes('/raw-trace-sources')).map(({ method, path, query, body, headers }) => ({
      method, path, query, body, contentType: headers['content-type'],
      context: headers['x-agilelynx-context'], authenticated: headers['authorization'] === `Bearer ${app!.token}`,
    }));
    const patch = app.requests.findLast(({ method, path }) => method === 'PATCH' && path === runPath);
    return { result, attempts: traceFiles, rawRequests, signals, traces, patch: patch?.body,
      probePath, tracePath, context, timeline, exitWitness, requests: app.requests.map(({ path }) => path) };
  } finally {
    await app?.close();
    await rm(work, { recursive: true, force: true });
  }
}

for (const apiVersion of [2, 3] as const) {
  test(`API${apiVersion} declares each failed native ZIP only after the original signal confirms`, async () => {
    const run = await runFixture(apiVersion, 'retries');
    expect(run.result.code, run.result.out).toBe(1);
    expect(run.attempts).toHaveLength(4);
    expect(run.signals).toHaveLength(4);
    expect(run.patch).toMatchObject({ status: 'failed' });
    expect(run.attempts.find(attempt => attempt.title === 'native failure stays failed')?.errors.map(error => error.message).join()).toContain('original failure sentinel');
    expect(run.requests.some(path => /capture|stage|bind/iu.test(path))).toBe(false);

    const requestContext = apiVersion === 3 ? run.context.accountContextId : undefined;
    expect(run.rawRequests.filter(request => request.method === 'GET')).toEqual([
      { method: 'GET', path: run.probePath, query: '', body: undefined, contentType: undefined,
        context: requestContext, authenticated: true },
    ]);
    const passed = run.signals.find(signal => signal.status === 'passed');
    expect(passed).toMatchObject({ retry: 1 });
    expect(passed).not.toHaveProperty('workerIndex');
    const failures = run.signals.filter(signal => signal.status === 'failed');
    expect(failures).toHaveLength(3);
    expect(run.traces.map(trace => trace.signalSeq).sort()).toEqual(failures.map(signal => signal.seq).sort());
    expect(failures.some(signal => signal.workerIndex !== signal.parallelIndex)).toBe(true);
    for (const signal of failures) {
      const attempt = run.attempts.find(attempt => attempt.title === signal.titlePath?.at(-1) && attempt.retry === signal.retry);
      expect(signal).toMatchObject({
        testId: attempt?.testId, project: attempt?.project, status: attempt?.status, expectedStatus: attempt?.expectedStatus,
        retry: attempt?.retry, parallelIndex: attempt?.parallelIndex, workerIndex: attempt?.workerIndex,
      });
      expect(attempt?.traces).toHaveLength(1);
      const bytes = attempt!.traces[0]!;
      expect(await runnerHeader(bytes)).toMatchObject({ type: 'context-options', origin: 'testRunner', playwrightVersion: runnerVersion });
      const expected = {
        testId: attempt!.testId, project: attempt!.project, retry: attempt!.retry, parallelIndex: attempt!.parallelIndex,
        workerIndex: attempt!.workerIndex, status: attempt!.status, expectedStatus: attempt!.expectedStatus,
        producer: 'playwright-test-native', playwrightVersion: runnerVersion, bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      expect(run.traces.find(trace => trace.signalSeq === signal.seq)).toEqual({ signalSeq: signal.seq, body: expected, confirmedSignal: signal });
      expect(run.rawRequests.find(request => request.path === `${run.tracePath}/${signal.seq}`)).toEqual({
        method: 'PUT', path: `${run.tracePath}/${signal.seq}`, query: '', body: expected, contentType: 'application/json',
        context: requestContext, authenticated: true,
      });
    }
  });
}

test('a file trace override registers its native failure ZIP even when project trace is off', async () => {
  const run = await runFixture(2, 'file-trace');
  expect(run.result.code, run.result.out).toBe(1);
  expect(run.attempts).toHaveLength(1);
  const [attempt] = run.attempts;
  expect(attempt?.status).toBe('failed');
  expect(attempt?.traces).toHaveLength(1);
  const bytes = attempt!.traces[0]!;
  expect(await runnerHeader(bytes)).toMatchObject({ origin: 'testRunner', playwrightVersion: runnerVersion });
  expect(run.traces).toEqual([{
    signalSeq: run.signals[0]!.seq, confirmedSignal: run.signals[0],
    body: expect.objectContaining({ testId: attempt!.testId, project: attempt!.project, status: 'failed',
      workerIndex: attempt!.workerIndex, producer: 'playwright-test-native', bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') }),
  }]);
  expect(run.patch).toMatchObject({ status: 'failed' });
});

test('a custom path attachment named trace remains in the ordinary report and is never declared', async () => {
  const run = await runFixture(2, 'custom');
  expect(run.result.code, run.result.out).toBe(1);
  expect(run.attempts).toHaveLength(1);
  expect(run.attempts[0]?.traces.map(bytes => bytes.toString())).toEqual(['custom attachment bytes']);
  expect(run.signals).toHaveLength(1);
  expect(run.signals[0]?.attachments).toContainEqual(expect.objectContaining({ name: 'trace' }));
  expect(run.signals[0]).not.toHaveProperty('workerIndex');
  expect(run.traces).toEqual([]);
  expect(run.patch).toMatchObject({ status: 'failed' });
});

test('two same-name attachments are left untouched and cannot declare a source', async () => {
  const run = await runFixture(2, 'ambiguous');
  expect(run.result.code, run.result.out).toBe(1);
  expect(run.attempts).toHaveLength(1);
  const traces = run.attempts[0]!.traces;
  expect(traces).toHaveLength(2);
  expect(traces.some(bytes => bytes.equals(Buffer.from('custom attachment bytes')))).toBe(true);
  const archive = traces.find(bytes => bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])));
  expect(await runnerHeader(archive!)).toMatchObject({ origin: 'testRunner', playwrightVersion: runnerVersion });
  expect(run.signals).toHaveLength(1);
  expect(run.signals[0]?.attachments?.filter(({ name }) => name === 'trace')).toHaveLength(2);
  expect(run.signals[0]).not.toHaveProperty('workerIndex');
  expect(run.traces).toEqual([]);
  expect(run.patch).toMatchObject({ status: 'failed' });
});

test('an unknown capability leaves a native ZIP and ordinary report intact', async () => {
  const run = await runFixture(2, 'single', { capability: 'unsupported' });
  expect(run.result.code, run.result.out).toBe(1);
  expect(run.attempts).toHaveLength(1);
  expect(await runnerHeader(run.attempts[0]!.traces[0]!)).toMatchObject({ origin: 'testRunner', playwrightVersion: runnerVersion });
  expect(run.rawRequests.map(request => request.method)).toEqual(['GET']);
  expect(run.signals).toHaveLength(1);
  expect(run.signals[0]).not.toHaveProperty('workerIndex');
  expect(run.patch).toMatchObject({ status: 'failed' });
});

test('a rejected original signal cannot authorize declaration of a real native ZIP', async () => {
  const run = await runFixture(2, 'single', { acceptSignals: false });
  expect(run.result.code, run.result.out).toBe(1);
  expect(run.attempts).toHaveLength(1);
  expect(await runnerHeader(run.attempts[0]!.traces[0]!)).toMatchObject({ origin: 'testRunner', playwrightVersion: runnerVersion });
  expect(run.rawRequests.map(request => request.method)).toEqual(['GET']);
  expect(run.signals).toHaveLength(1);
  expect(run.signals[0]?.workerIndex).toBe(run.attempts[0]?.workerIndex);
  expect(run.patch).toMatchObject({ status: 'failed' });
});

test('a held capability response cannot delay the due signal or final PATCH', async () => {
  test.setTimeout(15_000);
  const work = await mkdtemp(join(tmpdir(), 'agilelynx-held-raw-trace-probe-'));
  const runId = randomUUID();
  const app = await startFakeApp({ runId: () => runId });
  const reporter = new AgilelynxReporter();
  const timeline: Timeline = [];
  const record = (event: string) => timeline.push({ event, time: performance.now() });
  const probeDelay = 750;
  let probeOpened!: () => void;
  const opened = new Promise<void>(resolve => { probeOpened = resolve; });
  let probeReleased!: () => void;
  const released = new Promise<void>(resolve => { probeReleased = resolve; });
  let signal: SignalWithWorker | undefined;
  try {
    app.intercept('GET', '/raw-trace-sources', (_, res) => {
      record('probe-arrived');
      res.once('close', () => record('probe-closed'));
      setTimeout(() => {
        record('server-releases-probe');
        if (!res.destroyed) res.writeHead(200, sourceHeaders).end('{"version":"raw-trace-source-v1"}');
        probeReleased();
      }, probeDelay);
      probeOpened();
    });
    app.intercept('POST', `/runs/${runId}/signals`, (req, res) => {
      signal = (req.body as { signals: SignalWithWorker[] }).signals[0];
      res.once('finish', () => record('signal-confirmed'));
      res.writeHead(204).end();
    });
    app.intercept('PATCH', `/runs/${runId}`, (_, res) => {
      res.once('finish', () => record('final-patch-confirmed'));
      res.writeHead(204).end();
    });
    const envSpec = join(work, 'test.env.json');
    await writeFile(envSpec, JSON.stringify({ version: 1, name: 'held-probe', kernelMajor, profiles: ['qa-a'] }));
    const project = { name: 'held-probe', use: { agilelynx: { envSpec, appDataDir: app.dir } } };
    const location = { file: join(work, 'ordinary.spec.ts'), line: 1, column: 1 };
    const attempt = {
      id: 'ordinary-failure', titlePath: () => ['', project.name, 'ordinary failure'], location,
      parent: { project: () => project }, expectedStatus: 'passed', outcome: () => 'unexpected',
    } as unknown as TestCase;
    const root = { suites: [{ project: () => project }], allTests: () => [attempt] } as unknown as Suite;
    const config = { rootDir: work, configFile: join(work, 'playwright.config.ts'), workers: 1, version: runnerVersion, projects: [project] } as unknown as FullConfig;

    // Drive the real reporter immediately when the server receives the probe. A child worker's
    // variable startup and browser connection could otherwise let the probe expire before onTestEnd.
    await Promise.all([reporter.onBegin(config, root), opened]);
    reporter.onTestEnd(attempt, { status: 'failed', duration: 1, retry: 0, parallelIndex: 0,
      workerIndex: 1, attachments: [] } as unknown as TestResult);
    await reporter.onEnd({ status: 'failed', startTime: new Date(), duration: 1 });
    await released;

    expect(timeline.map(({ event }) => event)).toEqual([
      'probe-arrived', 'signal-confirmed', 'final-patch-confirmed', 'probe-closed', 'server-releases-probe',
    ]);
    expect(signal).toMatchObject({ testId: 'ordinary-failure', status: 'failed' });
    expect(signal).not.toHaveProperty('workerIndex');
    expect(app.requests.some(({ method }) => method === 'PUT')).toBe(false);
    expect(app.requests.findLast(({ method }) => method === 'PATCH')?.body).toMatchObject({ status: 'failed' });
    await attachTimeline(timeline);
  } finally {
    await app.close();
    await rm(work, { recursive: true, force: true });
  }
});

async function attachTimeline(timeline: Timeline) {
  await test.info().attach('HTTP events (ms from first event)', {
    body: JSON.stringify(timeline.map(({ event, time }) => ({ event, elapsedMs: Math.round(time - timeline[0]!.time) }))),
    contentType: 'application/json',
  });
}

test('a held PUT is cancelled by the reporter deadline after ordinary final PATCH succeeds', async () => {
  const run = await runFixture(2, 'single', { holdPut: true });
  expect(run.result.code, run.result.out).toBe(1);
  expect(run.attempts).toHaveLength(1);
  expect(run.attempts[0]?.errors.map(error => error.message).join()).toContain('original failure sentinel');
  expect(run.patch).toMatchObject({ status: 'failed', totals: { failed: 1 } });
  expect(run.signals).toHaveLength(1);
  expect(run.traces).toEqual([expect.objectContaining({ confirmedSignal: run.signals[0] })]);
  expect(run.rawRequests.map(request => request.method)).toEqual(['GET', 'PUT']);
  expect(run.exitWitness).toBe('closed before exit');
  const eventTime = (event: string) => run.timeline.find(entry => entry.event === event)?.time ?? NaN;
  await attachTimeline(run.timeline);
  expect(eventTime('signal-confirmed')).toBeLessThan(eventTime('put-arrived'));
  expect(eventTime('final-patch-confirmed')).toBeLessThan(eventTime('put-aborted'));
  expect(eventTime('put-aborted')).toBeLessThan(eventTime('child-exited'));
  expect(eventTime('put-aborted') - eventTime('put-arrived')).toBeLessThan(900);
  expect(eventTime('put-aborted') - eventTime('put-arrived')).toBeGreaterThan(200);
});

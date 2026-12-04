import { createServer } from 'node:http';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AppClient } from '../../src/client.js';
import { CAPTURE_REF_NAME, CAPTURE_REF_TYPE, captureForClient, CaptureRunState, captureUsage, type CaptureAttempt } from '../../src/failure-capture.js';
import AgilelynxReporter from '../../src/reporter.js';
import { createReporterBridge, reporterRunBinding } from '../../src/run-binding.js';

const runId = '00000000-0000-4000-8000-000000000001';
const captureId = '00000000-0000-4000-8000-000000000002';
const usageId = '00000000-0000-4000-8000-000000000003';
const stageId = '00000000-0000-4000-8000-000000000004';
const attempt: CaptureAttempt = {
  caseAttemptId: '00000000-0000-4000-8000-000000000005', project: 'fixture', testId: 'case', retry: 0,
  parallelIndex: 0, workerIndex: 0, status: 'failed', expectedStatus: 'passed',
};
const runPath = `/runs/${runId}/failure-capture`;
const fileProbe = '/failure-capture-file-sources';
const filePath = `${runPath}/file-sources/7/trace`;
const boundRef = { version: 1 as const, runId, captureId, stageId, attempt };
const traceFingerprint = { kind: 'trace' as const, bytes: 2048, sha256: '1'.repeat(64), playwrightVersion: '1.64.1' };
const stagePath = `${runPath}/stages/${attempt.caseAttemptId}`;
const origin = 'https://fixture.example.test';
const contextId = '00000000-0000-4000-8000-00000000000a';
const workspaceId = '00000000-0000-4000-8000-00000000000b';
const scopedStagePath = `/workspaces/${workspaceId}${stagePath}`;
const expiration = () => Math.floor(Date.now() / 1000) + 120;
const authorization = () => ({ version: 1 as const, captureId, origins: [origin], expiresAt: expiration() });

let dir: string;
let marker: string;
let requests: string[];
let received: Map<string, unknown[]>;
let apiVersion: number;
let currentContext: string;
let handle: (path: string, reply: import('node:http').ServerResponse) => void;
let server: ReturnType<typeof createServer>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agilelynx-capture-test-'));
  marker = join(dir, 'disabled');
  requests = [];
  received = new Map();
  apiVersion = 2;
  currentContext = contextId;
  server = createServer((req, reply) => {
    const path = req.url!.slice('/api/v1'.length);
    requests.push(path);
    if (path === '/status') return reply.end(JSON.stringify({ apiVersion, version: 'test' }));
    if (path === '/context') return reply.end(JSON.stringify({ accountContextId: currentContext,
      personalWorkspaceId: workspaceId, accountId: null }));
    reply.setHeader('cache-control', 'no-store');
    reply.setHeader('content-type', 'application/json');
    const chunks: Buffer[] = [];
    req.on('data', (data: Buffer) => chunks.push(data));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      received.set(path, [...(received.get(path) ?? []), raw ? JSON.parse(raw) : undefined]);
      handle(path, reply);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as import('node:net').AddressInfo;
  writeFileSync(join(dir, 'api_port'), String(address.port));
  writeFileSync(join(dir, 'api_token'), 'local-test-value');
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

async function connect() {
  const app = await AppClient.connect(dir);
  const scope = apiVersion >= 3 ? await app.workspace() : undefined;
  const capture = (await app[captureForClient](new CaptureRunState(marker), scope))!;
  return { app, scope, capture };
}

it.each([['{"version":"future"}', 200], ['{"version":"failure-file-source-v1","extra":true}', 200], ['', 404]])(
  'leaves file registration disabled for an unavailable capability', async (body, status) => {
    handle = (_, reply) => { reply.writeHead(status).end(body); };
    const { capture } = await connect();
    expect(await capture.probeFileSources(performance.now() + 500)).toBe(false);
    expect(await capture.registerFileSource(boundRef, 7, traceFingerprint, performance.now() + 500)).toBe(false);
    expect(requests).toEqual(['/status', fileProbe]);
  });

it.each([404, 0])('confirms the exact original registration once after status %s', async (first) => {
  handle = (route, reply) => {
    if (route === fileProbe) return void reply.end('{"version":"failure-file-source-v1"}');
    if (received.get(route)?.length === 1) {
      if (!first) return void reply.destroy();
      return void reply.writeHead(404).end('{"error":{"code":"failure_bundle_source_unavailable"}}');
    }
    reply.writeHead(201).end('{"signalSeq":7,"kind":"trace"}');
  };
  const { capture } = await connect();
  expect(await capture.probeFileSources(performance.now() + 500)).toBe(true);
  expect(await capture.registerFileSource(boundRef, 7, traceFingerprint, performance.now() + 800)).toBe(true);
  const { kind, ...fingerprint } = traceFingerprint;
  expect(received.get(filePath)).toEqual([{ captureId, stageId, ...fingerprint }, { captureId, stageId, ...fingerprint }]);
});

it.each([[401, '{}'], [409, '{}'], [404, '{"error":{"code":"other"}}'], [200, '{"signalSeq":8,"kind":"trace"}']])(
  'does not confirm a definitive or invalid file registration response (%s)', async (status, body) => {
    handle = (route, reply) => {
      if (route === fileProbe) return void reply.end('{"version":"failure-file-source-v1"}');
      reply.writeHead(status).end(body);
    };
    const { capture } = await connect();
    expect(await capture.probeFileSources(performance.now() + 500)).toBe(true);
    expect(await capture.registerFileSource(boundRef, 7, traceFingerprint, performance.now() + 500)).toBe(false);
    expect(requests.filter(route => route === filePath)).toHaveLength(1);
  });

it('drops file source work on a changed original scoped identity or exhausted absolute budget', async () => {
  apiVersion = 3;
  const scopedProbe = `/workspaces/${workspaceId}${fileProbe}`;
  handle = (route, reply) => {
    if (route === scopedProbe) return void reply.end('{"version":"failure-file-source-v1"}');
    reply.writeHead(500).end('{}');
  };
  const { capture } = await connect();
  expect(await capture.probeFileSources(performance.now() + 500)).toBe(true);
  expect(await capture.registerFileSource(boundRef, 7, traceFingerprint, performance.now())).toBe(false);
  currentContext = '00000000-0000-4000-8000-000000000011';
  expect(await capture.registerFileSource(boundRef, 7, traceFingerprint, performance.now() + 500)).toBe(false);
  expect(requests).not.toContain(`/workspaces/${workspaceId}${filePath}`);
  expect(capture.active()).toBe(false);
});

it('invalidates the shared API2 capture after a file source 401 and never sends the next kind', async () => {
  handle = (route, reply) => {
    if (route === fileProbe) return void reply.end('{"version":"failure-file-source-v1"}');
    reply.writeHead(401).end('{"error":{"code":"unauthorized"}}');
  };
  const first = await connect();
  const second = await connect();
  expect(await first.capture.probeFileSources(performance.now() + 500)).toBe(true);
  expect(await first.capture.registerFileSource(boundRef, 7, traceFingerprint, performance.now() + 500)).toBe(false);
  expect(first.capture.active()).toBe(false);
  expect(second.capture.active()).toBe(false);
  expect(await first.capture.registerFileSource(boundRef, 7, { kind: 'screenshot', bytes: 10, sha256: '0'.repeat(64) },
    performance.now() + 500)).toBe(false);
  expect(requests.filter(route => route.includes('/file-sources/'))).toEqual([filePath]);
});

it('permanently invalidates API2 when discovery vanishes after the registration was sent', async () => {
  handle = (route, reply) => {
    if (route === fileProbe) return void reply.end('{"version":"failure-file-source-v1"}');
    unlinkSync(join(dir, 'api_token'));
    reply.writeHead(201).end('{"signalSeq":7,"kind":"trace"}');
  };
  const { capture } = await connect();
  expect(await capture.probeFileSources(performance.now() + 500)).toBe(true);
  expect(await capture.registerFileSource(boundRef, 7, traceFingerprint, performance.now() + 500)).toBe(false);
  writeFileSync(join(dir, 'api_token'), 'local-test-value');
  expect(capture.active()).toBe(false);
});

it('performs at most one identical confirmation for a source whose Bind proof remains pending', async () => {
  handle = (route, reply) => {
    if (route === fileProbe) return void reply.end('{"version":"failure-file-source-v1"}');
    reply.writeHead(404).end('{"error":{"code":"failure_bundle_source_unavailable"}}');
  };
  const { capture } = await connect();
  expect(await capture.probeFileSources(performance.now() + 500)).toBe(true);
  expect(await capture.registerFileSource(boundRef, 7, traceFingerprint, performance.now() + 500)).toBe(false);
  expect(received.get(filePath)).toHaveLength(2);
  expect(received.get(filePath)?.[0]).toEqual(received.get(filePath)?.[1]);
});

it('rejects a duplicate capability key and does not authorize', async () => {
  handle = (_, reply) => { reply.end('{"version":2,"version":1}'); };
  const { capture } = await connect();
  expect(await capture.authorize(runId, runId, performance.now() + 500)).toBeUndefined();
  expect(requests).toEqual(['/status', '/failure-capture']);
});

it('shares permanent API2 invalidation across two handles and leaves ordinary API2 usable', async () => {
  handle = (path, reply) => {
    if (path === stagePath) reply.statusCode = 401;
    reply.end(path === '/profiles' ? '[]' : '{}');
  };
  const one = await connect();
  const two = await connect();
  const assigned = two.capture.worker({ runId, project: 'fixture', authorization: authorization() },
    { usageId, expiresAt: expiration() }, 0, 0);
  const owner = one.capture.worker({ runId, project: 'fixture', authorization: authorization() },
    { usageId, expiresAt: expiration() }, 0, 0);
  const snapshot = { origins: [], pages: [], missing: [{ kind: 'identity', reason: 'pageClosed' }] } as const;
  expect(await owner.stage(attempt, snapshot, performance.now() + 500)).toBeUndefined();
  expect(await assigned.stage(attempt, snapshot, performance.now() + 500)).toBeUndefined();
  expect(await two.app.profiles()).toEqual([]);
  expect(requests.filter((path) => path === stagePath)).toHaveLength(1);
});

it('drops an otherwise valid Stage reply when discovery was replaced with identical bytes', async () => {
  handle = (path, reply) => {
    if (path === stagePath) writeFileSync(join(dir, 'api_token'), 'local-test-value');
    reply.statusCode = 201;
    reply.end(JSON.stringify({ stageId, expiresAt: expiration() }));
  };
  const { capture } = await connect();
  const owner = capture.worker({ runId, project: 'fixture', authorization: authorization() },
    { usageId, expiresAt: expiration() }, 0, 0);
  const snapshot = { origins: [], pages: [], missing: [{ kind: 'identity', reason: 'pageClosed' }] } as const;
  expect(await owner.stage(attempt, snapshot, performance.now() + 800)).toBeUndefined();
  expect(requests).toContain(stagePath);
  expect(capture.active()).toBe(false);
});

it('counts a stalled response body against the same Stage deadline', async () => {
  let finished = false;
  handle = (_, reply) => {
    reply.statusCode = 201;
    reply.write('{');
    const timer = setTimeout(() => {
      finished = true;
      reply.end(`"stageId":"${stageId}","expiresAt":${expiration()}}`);
    }, 450);
    reply.on('close', () => clearTimeout(timer));
  };
  const { capture } = await connect();
  const owner = capture.worker({ runId, project: 'fixture', authorization: authorization() },
    { usageId, expiresAt: expiration() }, 0, 0);
  const snapshot = { origins: [], pages: [], missing: [{ kind: 'identity', reason: 'pageClosed' }] } as const;
  expect(await owner.stage(attempt, snapshot, performance.now() + 160)).toBeUndefined();
  expect(requests).toContain(stagePath);
  expect(finished).toBe(false);
});

it('applies the same absolute Stage deadline across scoped 401 recovery', async () => {
  apiVersion = 3;
  let requestsSent = 0;
  let finishedSecond = false;
  handle = (_, reply) => {
    const request = ++requestsSent;
    const timer = setTimeout(() => {
      if (request === 1) reply.writeHead(401).end('{}');
      else {
        finishedSecond = true;
        reply.writeHead(201).end(JSON.stringify({ stageId, expiresAt: expiration() }));
      }
    }, 130);
    reply.on('close', () => clearTimeout(timer));
  };
  const { capture } = await connect();
  const owner = capture.worker({ runId, project: 'fixture', authorization: authorization() },
    { usageId, expiresAt: expiration() }, 0, 0);
  expect(await owner.stage(attempt, { origins: [], pages: [], missing: [] }, performance.now() + 210)).toBeUndefined();
  expect(requestsSent).toBe(2);
  expect(finishedSecond).toBe(false);
  expect(received.get(scopedStagePath)![0]).toEqual(received.get(scopedStagePath)![1]);
});

it('does not send a scoped Stage to another account even under unchanged discovery', async () => {
  apiVersion = 3;
  handle = (_, reply) => { reply.end('{}'); };
  const { capture } = await connect();
  const owner = capture.worker({ runId, project: 'fixture', authorization: authorization() },
    { usageId, expiresAt: expiration() }, 0, 0);
  currentContext = '00000000-0000-4000-8000-000000000011';
  expect(await owner.stage(attempt, { origins: [], pages: [], missing: [] }, performance.now() + 500)).toBeUndefined();
  expect(requests).not.toContain(scopedStagePath);
  expect(capture.active()).toBe(false);
});

it('uses one scoped start attempt key and binds against that launch’s issued capture usage', async () => {
  apiVersion = 3;
  const profileId = '00000000-0000-4000-8000-00000000000c';
  const instanceId = '00000000-0000-4000-8000-00000000000d';
  const claimId = '00000000-0000-4000-8000-00000000000e';
  const startPath = `/workspaces/${workspaceId}/profiles/${profileId}/start`;
  const grant = { runId, project: 'fixture', authorization: authorization() };
  const launch = { captureId, launchId: stageId, runId, project: 'fixture', parallelIndex: 0, workerIndex: 0 };
  handle = (path, reply) => {
    if (path === startPath) return void reply.end(JSON.stringify({ profileId, instanceId, claimId, profileUsageId: null,
      stateRevision: null, cdpReady: true, cdpEndpoint: 'http://127.0.0.1:9222', kernelBuild: 0, chromiumVersion: '152.0.0.0',
      warnings: [], failureCapture: { usageId, expiresAt: expiration() } }));
    if (path === scopedStagePath) return void reply.writeHead(201).end(JSON.stringify({ stageId, expiresAt: expiration() }));
    reply.writeHead(404).end();
  };
  const { scope, capture } = await connect();
  const response = await scope!.start(profileId, { headless: true }, { runId, project: 'fixture', parallelIndex: 0 },
    { client: capture, launch, deadline: performance.now() + 500 });
  expect(received.get(startPath)).toEqual([{ headless: true, attemptId: stageId, runId, project: 'fixture', parallelIndex: 0,
    failureCapture: launch }]);
  expect(response).toMatchObject({ profileId, instanceId, claimId, profileUsageId: null });
  const usage = captureUsage((response as { failureCapture?: unknown }).failureCapture)!;
  const worker = capture.worker(grant, usage, 0, 0);
  expect(await worker.stage(attempt, { origins: [], pages: [], missing: [] }, performance.now() + 500)).toMatchObject({ runId, stageId });
  expect(received.get(scopedStagePath)).toEqual([{ captureId, usageId, attempt, snapshot: { origins: [], pages: [], missing: [] } }]);
});

it('recovers an already accepted scoped startup when the POST response hangs', async () => {
  apiVersion = 3;
  const profileId = '00000000-0000-4000-8000-00000000000c';
  const instanceId = '00000000-0000-4000-8000-00000000000d';
  const claimId = '00000000-0000-4000-8000-00000000000e';
  const profilePath = `/workspaces/${workspaceId}/profiles/${profileId}`;
  const launch = { captureId, launchId: stageId, runId, project: 'fixture', parallelIndex: 0, workerIndex: 0 };
  const started = { profileId, instanceId, claimId, profileUsageId: null, stateRevision: null, cdpReady: true,
    cdpEndpoint: 'http://127.0.0.1:9222', kernelBuild: 0, chromiumVersion: '152.0.0.0', warnings: [],
    failureCapture: { usageId, expiresAt: expiration() } };
  handle = (path, reply) => {
    if (path === `${profilePath}/start`) return;
    if (path === `${profilePath}/attempts/${stageId}`) return void reply.end(JSON.stringify({ status: 'started', result: started }));
    reply.writeHead(404).end();
  };
  const { scope, capture } = await connect();
  const result = await scope!.start(profileId, {}, { runId, project: 'fixture', parallelIndex: 0 },
    { client: capture, launch, deadline: performance.now() + 420 });
  expect(result).toEqual(started);
  expect(requests.filter((path) => path.startsWith(profilePath))).toEqual([`${profilePath}/start`, `${profilePath}/attempts/${stageId}`]);
});

it('rejects Stage from the wrong worker, unexpected origin, oversized payload or expired budget before sending', async () => {
  handle = (_, reply) => { reply.writeHead(500).end(); };
  const { capture } = await connect();
  const owner = capture.worker({ runId, project: 'fixture', authorization: authorization() },
    { usageId, expiresAt: expiration() }, 0, 0);
  const empty = { origins: [], pages: [], missing: [] };
  const deadline = performance.now() + 500;
  expect(await owner.stage({ ...attempt, workerIndex: 1 }, empty, deadline)).toBeUndefined();
  expect(await owner.stage(attempt, { ...empty, missing: [{ kind: 'identity', reason: 'originChanged',
    origin: 'https://unapproved.example.test' }] }, deadline)).toBeUndefined();
  expect(await owner.stage(attempt, { ...empty, pages: [{ pageId: stageId, origin,
    sessionStorage: { key: 'é'.repeat(525_000) } }] }, deadline)).toBeUndefined();
  expect(await owner.stage(attempt, empty, performance.now())).toBeUndefined();
  expect(await owner.stage(attempt, empty, Infinity)).toBeUndefined();
  expect(requests).not.toContain(stagePath);
});

it('retains ordinary scoped registration for indistinguishable project names while rejecting ambiguous capture', async () => {
  const bridge = createReporterBridge(true);
  const scoped = { project: 'fixture', contextId, runId, appDataDir: dir, envSpecDigest: 'test-digest' };
  const captured = { ...scoped, capture: { grant: { runId, project: 'fixture', authorization: authorization() }, discoveryStamp: 'test' } };
  try {
    bridge.publish([captured, captured]);
    expect(await reporterRunBinding('fixture')).toMatchObject({ ...scoped, capture: undefined });
  } finally {
    bridge.close();
  }
});

it('keeps the ordinary API2 launch result when discovery changes after the launch was sent', async () => {
  const result = { cdpReady: true, cdpEndpoint: 'http://127.0.0.1:9222', kernelBuild: 0, chromiumVersion: '152.0.0.0', warnings: [] };
  const route = '/profiles/fixture/start';
  handle = (_, reply) => {
    writeFileSync(join(dir, 'api_token'), 'rotated-local-value');
    reply.end(JSON.stringify({ ...result, failureCapture: { usageId, expiresAt: expiration() } }));
  };
  const { capture } = await connect();
  expect(await capture.launchRequest('POST', route, { failureCapture: { launchId: stageId } }, performance.now() + 500)).toEqual(result);
  expect(capture.active()).toBe(false);
  expect(requests.filter((path) => path === route)).toHaveLength(1);
});

it('preserves an API2 launch 401 while permanently refusing any second extended start', async () => {
  const route = '/profiles/fixture/start';
  handle = (_, reply) => { reply.writeHead(401).end('{}'); };
  const { capture } = await connect();
  await expect(capture.launchRequest('POST', route, { failureCapture: { launchId: stageId } }, performance.now() + 500))
    .rejects.toMatchObject({ code: 'unauthorized' });
  expect(capture.active()).toBe(false);
  expect(requests.filter((path) => path === route)).toHaveLength(1);
});

it('requires the original keyed launch to still confirm the same usage before sampling', async () => {
  const route = '/profiles/fixture/start';
  const endpoint = 'http://127.0.0.1:9222';
  const launch = { headless: true, failureCapture: { captureId, launchId: stageId, runId, project: 'fixture',
    workerIndex: 0, parallelIndex: 0 } };
  const usage = { usageId, expiresAt: expiration() };
  let owned = true;
  handle = (_, reply) => { reply.end(JSON.stringify({ cdpReady: true, cdpEndpoint: endpoint, failureCapture: owned ? usage : null })); };
  const { capture } = await connect();
  await capture.launchRequest('POST', route, launch, performance.now() + 500);
  const worker = capture.worker({ runId, project: 'fixture', authorization: authorization() }, usage, 0, 0,
    (deadline) => capture.confirmUsage('fixture', { request: launch }, endpoint, usage, deadline));
  expect(await worker.verify(performance.now() + 500)).toBe(true);
  owned = false;
  expect(await worker.verify(performance.now() + 500)).toBe(false);
  expect(received.get(route)).toEqual([launch, launch, launch]);
  expect(requests).not.toContain(stagePath);
});

it('checks the actual scoped attempt and refuses a replacement claim even when usage and CDP match', async () => {
  apiVersion = 3;
  const profileId = '00000000-0000-4000-8000-00000000000c';
  const instanceId = '00000000-0000-4000-8000-00000000000d';
  const claimId = '00000000-0000-4000-8000-00000000000e';
  const route = `/workspaces/${workspaceId}/profiles/${profileId}/attempts/${stageId}`;
  const endpoint = 'http://127.0.0.1:9222';
  const usage = { usageId, expiresAt: expiration() };
  let activeClaim = claimId;
  handle = (_, reply) => { reply.end(JSON.stringify({ status: 'started', result: { cdpReady: true, cdpEndpoint: endpoint,
    profileId, instanceId, claimId: activeClaim, failureCapture: usage } })); };
  const { capture } = await connect();
  const confirm = () => capture.confirmUsage(profileId, { launchId: stageId, instanceId, claimId }, endpoint, usage, performance.now() + 500);
  expect(await confirm()).toBe(true);
  activeClaim = '00000000-0000-4000-8000-00000000000f';
  expect(await confirm()).toBe(false);
  expect(requests.filter((path) => path === route)).toHaveLength(2);
  expect(requests.some((path) => path.endsWith('/start'))).toBe(false);
});

it.each([{ label: 'completed', stalled: false }, { label: 'stalled', stalled: true }])(
  'reports ordinary signals and result separately from a $label Bind', async ({ stalled }) => {
  const spec = join(dir, 'env.json');
  writeFileSync(spec, JSON.stringify({ version: 1, name: 'fixture', kernelMajor: 152, profiles: ['qa-a'] }));
  process.env.AGILELYNX_FAILURE_CAPTURE_GRANT = runId;
  let finalPatchArrivedDuringBind = false;
  let pendingBind: import('node:http').ServerResponse | undefined;
  handle = (path, reply) => {
    switch (path) {
      case '/runs': return void reply.end(JSON.stringify({ id: runId }));
      case '/failure-capture': return void reply.end('{"version":1}');
      case `${runPath}/authorize`: return void reply.end(JSON.stringify(authorization()));
      case stagePath: return void reply.end(JSON.stringify({ stageId, expiresAt: expiration() }));
      case `/runs/${runId}/signals`: return void reply.writeHead(204).end();
      case `${runPath}/bindings/0`:
        pendingBind = reply;
        finalPatchArrivedDuringBind = requests.includes(`/runs/${runId}`);
        if (finalPatchArrivedDuringBind && !stalled) reply.end(JSON.stringify({ stageId, signalSeq: 0 }));
        return;
      case `/runs/${runId}`:
        if (pendingBind) {
          finalPatchArrivedDuringBind = true;
          if (!stalled) pendingBind.end(JSON.stringify({ stageId, signalSeq: 0 }));
        }
        return void reply.writeHead(204).end();
      default: return void reply.writeHead(404).end();
    }
  };
  const reporter = new AgilelynxReporter(stalled ? { endTimeoutMs: 300 } : undefined);
  const test = {
    id: 'case', parent: { project: () => ({ name: 'fixture' }) }, expectedStatus: 'passed',
    titlePath: () => ['fixture', 'case'], location: { file: spec, line: 1 }, outcome: () => 'unexpected',
  };
  let finished = false;
  try {
    await reporter.onBegin({ rootDir: dir, version: '1.64.1', workers: 1, projects: [
      { name: 'fixture', use: { agilelynx: { envSpec: spec, appDataDir: dir } } },
    ] } as never, { suites: [{ project: () => ({ name: 'fixture' }) }], allTests: () => [test] } as never);
    expect(process.env.AGILELYNX_FAILURE_CAPTURE_GRANT).toBeUndefined();
    const { capture } = await connect();
    const worker = capture.worker({ runId, project: 'fixture', authorization: authorization() },
      { usageId, expiresAt: expiration() }, 0, 0);
    const ref = await worker.stage(attempt, { origins: [], pages: [], missing: [{ kind: 'identity', reason: 'pageClosed' }] },
      performance.now() + 500);
    const valid = { name: CAPTURE_REF_NAME, contentType: CAPTURE_REF_TYPE, body: Buffer.from(JSON.stringify(ref)) };
    reporter.onTestEnd(test as never, { status: 'failed', duration: 10, retry: 0, parallelIndex: 0, workerIndex: 0,
      attachments: [valid] } as never);
    reporter.onTestEnd(test as never, { status: 'failed', duration: 10, retry: 0, parallelIndex: 0, workerIndex: 1,
      attachments: [valid] } as never);
    reporter.onTestEnd(test as never, { status: 'failed', duration: 10, retry: 0, parallelIndex: 0, workerIndex: 0,
      attachments: [{ ...valid, path: spec }] } as never);
    const endStarted = performance.now();
    expect(await reporter.onEnd({ status: 'failed' } as never)).toBeUndefined();
    finished = true;
    if (stalled) expect(performance.now() - endStarted).toBeLessThan(800);
    expect(received.get(`${runPath}/authorize`)).toEqual([{ grantId: runId }]);
    expect(received.get(`${runPath}/bindings/0`)).toEqual([{ captureId, stageId, attempt }]);
    expect(requests.filter((path) => path.includes('/bindings/'))).toEqual([`${runPath}/bindings/0`]);
    expect(requests.indexOf(`/runs/${runId}/signals`)).toBeLessThan(requests.indexOf(`${runPath}/bindings/0`));
    expect(received.get(`/runs/${runId}/signals`)).toEqual([{
      signals: [0, 1, 2].map((seq) => expect.objectContaining({ seq, status: 'failed', attachments: [] })),
    }]);
    expect(finalPatchArrivedDuringBind).toBe(true);
  } finally {
    delete process.env.AGILELYNX_FAILURE_CAPTURE_GRANT;
    if (!finished) await reporter.onEnd({ status: 'failed' } as never);
  }
});

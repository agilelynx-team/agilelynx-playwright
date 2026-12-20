import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppClient } from '../../src/client.js';
import { main } from '../../src/cli.js';
import { loadEnvSpec, type EnvSpecV2 } from '../../src/env-spec.js';
import AgilelynxReporter from '../../src/reporter.js';
import { createReporterBridge, envSpecDigest } from '../../src/run-binding.js';
import { openWorkerSession } from '../../src/session.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';
import api3Vectors from '../vectors/local-api-v3.examples.json';
import envSpecV2Vectors from '../vectors/env-spec-v2.examples.json';

// An opaque synthetic business denial, independent of any new protocol spelling.
const denied = { error: { code: 'fixture_only_scope_denied', message: '当前主体不允许该请求' } };

let app: FakeApp;
let specPath: string;

beforeEach(async () => {
  vi.stubEnv('AGILELYNX_ENV', undefined);
  app = await startFakeApp({ apiVersion: 2 });
  specPath = join(app.dir, 'personal.env.json');
  writeFileSync(specPath, JSON.stringify({ version: 1, name: 'personal', kernelMajor: 152, profiles: ['qa-a', 'qa-b'] }));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await app.close();
});

function openPersonalWorker(slot: number) {
  return openWorkerSession(
    { envSpec: specPath, appDataDir: app.dir, headless: true, fallback: 'playwright' },
    slot,
    app.dir,
  ).then(async (session) => {
    await session.close();
    return { mode: session.mode };
  }, (error: unknown) => ({ error }));
}

it('API2 stops after a Bearer refresh reaches a personal-list business denial', async () => {
  const status = app.holdResponse('GET', '/status');
  const oldToken = app.token;
  const outcome = openPersonalWorker(0);

  const handshake = await status;
  app.rotateToken();
  app.respond('GET', '/profiles', 403, denied, { times: 1 });
  handshake.reply(200, { version: '0.0.0-fake', apiVersion: 2 });

  expect(await outcome).toMatchObject(denied);
  expect(app.requests.map(({ method, path }) => [method, path])).toEqual([
    ['GET', '/status'],
    ['GET', '/profiles'],
    ['GET', '/profiles'],
  ]);
  expect(app.requests[1]?.headers.authorization === `Bearer ${oldToken}`).toBe(true);
  expect(app.requests[2]?.headers.authorization === `Bearer ${app.token}`).toBe(true);
});

it('API2 preserves a delayed start denial without retrying or stopping another Profile', async () => {
  const start = app.holdResponse('POST', '/profiles/p-b/start');
  const oldToken = app.token;
  const outcome = openPersonalWorker(1);

  const held = await start;
  app.rotateToken();
  held.reply(403, denied);

  expect(await outcome).toMatchObject(denied);
  expect(held.request.headers.authorization === `Bearer ${oldToken}`).toBe(true);
  expect(app.requests.map(({ method, path }) => [method, path])).toEqual([
    ['GET', '/status'],
    ['GET', '/profiles'],
    ['POST', '/profiles/p-b/start'],
  ]);
});

it('API2 retries Bearer at most once before the producer’s old stop lock', async () => {
  const vector = api3Vectors.behavior.find(({ name }) => name === 'legacy_stop_locked_after_switch')!;
  const stopPath = vector.path.slice('/api/v1'.length);
  const profileId = stopPath.split('/').at(-2)!;
  const client = await AppClient.connect(app.dir);
  const oldToken = app.token;
  app.rotateToken();
  app.respond(vector.method, stopPath, vector.status, {
    error: { code: vector.code, message: '当前主体已变更' },
  }, { times: 1 });

  await expect(client.stop(profileId)).rejects.toMatchObject({ code: vector.code });
  expect(app.requests.map(({ method, path }) => [method, path])).toEqual([
    ['GET', '/status'],
    [vector.method, stopPath],
    [vector.method, stopPath],
  ]);
  expect(app.requests[1]?.headers.authorization === `Bearer ${oldToken}`).toBe(true);
  expect(app.requests[2]?.headers.authorization === `Bearer ${app.token}`).toBe(true);
});

it('API2 rejects a valid producer Env Spec v2 before profile lookup or fallback', async () => {
  const vector = envSpecV2Vectors.vectors.find(({ name }) => name === 'team_slug_and_worker_order')!;
  writeFileSync(specPath, JSON.stringify(vector.value));

  expect(await openPersonalWorker(1)).toMatchObject({ error: { code: 'app_too_old' } });
  expect(app.requests.map(({ method, path }) => [method, path])).toEqual([
    ['GET', '/status'],
  ]);
});

it.each(envSpecV2Vectors.vectors)('loads v2 vector $name with the producer result', async ({ value, valid }) => {
  writeFileSync(specPath, JSON.stringify(value));
  if (valid || value.version === 1) {
    await expect(loadEnvSpec(specPath, app.dir)).resolves.toMatchObject({ spec: value });
  } else {
    await expect(loadEnvSpec(specPath, app.dir)).rejects.toMatchObject({ code: 'env_spec_invalid' });
  }
});

it('rejects repeated JSON keys in an otherwise valid team Env Spec', async () => {
  const vector = envSpecV2Vectors.vectors.find(({ valid }) => valid)!;
  writeFileSync(specPath, JSON.stringify(vector.value).replace('"version":2', '"version":2,"version":2'));
  await expect(loadEnvSpec(specPath, app.dir)).rejects.toMatchObject({ code: 'env_spec_invalid' });
});

it('negotiates API3 and uses the personal workspace for v1', async () => {
  const account = api3Vectors.valid.find(({ name }) => name === 'signed_in')!.value as { accountContextId: string; personalWorkspaceId: string };
  app.respond('GET', '/status', 200, api3Vectors.valid.find(({ name }) => name === 'handshake')!.value);
  app.respond('GET', '/context', 200, account);
  const profiles = `/workspaces/${account.personalWorkspaceId}/profiles`;
  const id = '00000000-0000-4000-8000-000000000021';
  app.respond('GET', profiles, 200, {
    items: [{ id, name: 'qa-a', kernelMajor: 152, running: false, hasBaseline: false }], nextCursor: null,
  });
  app.respond('POST', `${profiles}/${id}/start`, 403, denied);

  expect(await openPersonalWorker(0)).toMatchObject(denied);
  expect(app.requests.map(({ path }) => path)).toEqual(['/status', '/context', profiles, `${profiles}/${id}/start`]);
  expect(app.requests.at(-1)?.headers['x-agilelynx-context']).toBe(account.accountContextId);
  expect(app.requests.at(-1)?.body).toMatchObject({ attemptId: expect.any(String), runId: null, project: null, parallelIndex: null });
});

it('uses the ordinary timeout for personal scoped baseline GET and PUT with no replay', async () => {
  const context = sample<{ accountContextId: string; personalWorkspaceId: string }>('signed_in');
  const claim = sample<{ instanceId: string; claimId: string }>('baseline_claim_query_pair');
  const id = '00000000-0000-4000-8000-000000000021';
  const path = `/workspaces/${context.personalWorkspaceId}/profiles/${id}/baseline`;
  app.respond('GET', '/status', 200, sample('handshake'));
  app.respond('GET', '/context', 200, context);
  const client = await AppClient.connect(app.dir, { timeoutMs: 80, startTimeoutMs: 2_000 });
  const personal = (await client.workspace())!;
  app.clearRequests();
  const read = app.holdResponse('GET', path);
  const write = app.holdResponse('PUT', path);
  const profile = { id, name: 'qa-a', kernelMajor: 152, running: false, hasBaseline: true };
  const result = Promise.all([
    expect(personal.getBaseline(id, claim)).rejects.toMatchObject({ code: 'app_timeout' }),
    expect(personal.putBaseline(profile, { cookies: [], origins: [] })).rejects.toMatchObject({ code: 'app_timeout' }),
  ]);
  const [heldRead, heldWrite] = await Promise.all([read, write]);
  await result;
  expect(Object.fromEntries(new URLSearchParams(heldRead.request.query))).toEqual(claim);
  expect(heldWrite.request.body).toEqual({ cookies: [], origins: [] });
  expect(app.requests.map(({ method, path, headers }) => [method, path, headers['x-agilelynx-context']]))
    .toEqual(expect.arrayContaining([['GET', path, context.accountContextId], ['PUT', path, context.accountContextId]]));
  expect(app.requests).toHaveLength(2);
});

function sample<T>(name: string): T {
  const vector = api3Vectors.valid.find((entry) => entry.name === name);
  if (!vector) throw new Error(`Missing app vector: ${name}`);
  return vector.value as T;
}

function teamFixture() {
  const { value } = envSpecV2Vectors.vectors.find(({ valid }) => valid)!;
  const spec = value as EnvSpecV2;
  const context = sample<{ accountContextId: string; personalWorkspaceId: string; accountId: string }>('signed_in');
  const scope = `/workspaces/${spec.workspaceId}/groups/${spec.groupId}`;
  const profiles = spec.profiles.map(({ id }) => ({
    id, name: 'same display name', kernelMajor: spec.kernelMajor, running: false, hasBaseline: true,
    workspaceId: spec.workspaceId, groupId: spec.groupId, stateRevision: '8', baselineRevision: '2',
    syncState: 'ready', occupiedBy: null,
  }));
  writeFileSync(specPath, JSON.stringify(spec));
  app.respond('GET', '/status', 200, sample('handshake'));
  app.respond('GET', '/context', 200, context);
  app.respond('GET', `${scope}/profiles`, 200, { items: profiles, nextCursor: null });
  return { spec, context, scope, profiles, profilePath: `${scope}/profiles/${spec.profiles[0]!.id}` };
}

it('uses the ordered UUID across pages and rejects team kernel fallback', async () => {
  const { scope, profiles } = teamFixture();
  const cursor = 'opaque+/=?';
  app.respond('GET', `${scope}/profiles`, 200, { items: [profiles[1]], nextCursor: null });
  app.respond('GET', `${scope}/profiles`, 200, { items: [profiles[0]], nextCursor: cursor }, { times: 1 });
  const target = `${scope}/profiles/${profiles[1]!.id}/start`;
  app.respond('POST', target, 409, { error: { code: 'kernel_missing', message: 'missing' } });

  expect(await openPersonalWorker(1)).toMatchObject({ error: { code: 'kernel_missing' } });
  expect(new URLSearchParams(app.requests[3]?.query).get('cursor')).toBe(cursor);
  expect(app.requests.filter(({ method }) => method === 'POST').map(({ path }) => path)).toEqual([target]);
});

it('fails a team run before scoped calls when the app omits the capability', async () => {
  teamFixture();
  app.respond('GET', '/status', 200, { version: '0.1.0', apiVersion: 3, capabilities: [] });
  expect(await openPersonalWorker(0)).toMatchObject({ error: { code: 'app_too_old' } });
  expect(app.requests.map(({ path }) => path)).toEqual(['/status']);
});

it('does not launch Playwright fallback when a team file is valid but discovery is missing', async () => {
  teamFixture();
  unlinkSync(join(app.dir, 'api_port'));
  expect(await openPersonalWorker(0)).toMatchObject({ error: { code: 'app_not_running' } });
  expect(app.requests).toHaveLength(0);
});

it('fails closed when the reporter registered under a different account context', async () => {
  const { spec } = teamFixture();
  const bridge = createReporterBridge();
  try {
    bridge.publish([{
      appDataDir: app.dir, envSpecDigest: envSpecDigest(JSON.stringify(spec)), project: 'checkout',
      contextId: '00000000-0000-4000-8000-000000000998', runId: '00000000-0000-4000-8000-000000000999',
    }]);
    await expect(openWorkerSession({ envSpec: specPath, appDataDir: app.dir, fallback: 'playwright' },
      0, app.dir, true, 'checkout')).rejects.toMatchObject({ code: 'local_scope_changed' });
    expect(app.requests.map(({ path }) => path)).toEqual(['/status', '/context']);
  } finally {
    bridge.close();
  }
});

it('doctor uses read-only group access for a team scenario', async () => {
  const { spec, scope } = teamFixture();
  app.respond('GET', `${scope}/profile-access`, 200, {
    workspaceId: spec.workspaceId, groupId: spec.groupId, policyState: 'configured',
    canCreate: false, deviceEligible: true, canReadReport: true, canRun: true, canCopy: false, canExport: false,
  });
  vi.stubEnv('AGILELYNX_APP_DATA_DIR', app.dir);
  let output = '';
  const result = await main(['doctor', '--env', specPath], {
    stdin: new PassThrough(), stdout: { write: (s) => { output += s; } }, stderr: { write: (s) => { output += s; } },
  });
  expect(result, output).toBe(0);
  expect(output).toContain('团队启动资格');
  expect(app.requests.every(({ method }) => method === 'GET')).toBe(true);
  expect(app.requests.filter(({ path }) => path.endsWith('/profile-access')).map(({ path }) => path))
    .toEqual([`${scope}/profile-access`]);
});

it.each([false, true])('after 401 only repeats the scoped request when account context is unchanged (changed=%s)', async (changed) => {
  const { spec, context, scope } = teamFixture();
  const client = await AppClient.connect(app.dir);
  const workspace = (await client.workspace(spec))!;
  app.clearRequests();
  app.rotateToken();
  if (changed) {
    app.respond('GET', '/context', 200, { ...context, accountContextId: '00000000-0000-4000-8000-000000000999' });
    await expect(workspace.profiles()).rejects.toMatchObject({ code: 'local_scope_changed' });
  } else {
    await expect(workspace.profiles()).resolves.toHaveLength(2);
  }
  const path = `${scope}/profiles`;
  expect(app.requests.map((req) => req.path)).toEqual(changed ? [path, '/context'] : [path, '/context', path]);
  expect(app.requests[0]?.headers['x-agilelynx-context']).toBe(context.accountContextId);
  expect(app.requests[1]?.headers['x-agilelynx-context']).toBeUndefined();
  if (!changed) expect(app.requests[2]?.headers['x-agilelynx-context']).toBe(context.accountContextId);
});

it('recovers a timed out start by attempt ID, reads claim-scoped baseline, and polls claim stop', async () => {
  const { spec, scope, profilePath } = teamFixture();
  const client = await AppClient.connect(app.dir, { startTimeoutMs: 120, timeoutMs: 1_500 });
  const workspace = (await client.workspace(spec))!;
  const inFlight = app.holdResponse('POST', `${profilePath}/start`);
  const start = workspace.start(spec.profiles[0]!.id, { headless: true });
  const { request } = await inFlight;
  const { attemptId } = request.body as { attemptId: string };
  app.respond('GET', `${profilePath}/attempts/${attemptId}`, 200, sample('attempt_response_after_lost_http'));
  const opened = await start;

  const baseline = sample('team_baseline_allows_unknown_saved_at');
  app.respond('GET', `${profilePath}/baseline`, 200, baseline);
  await expect(workspace.getBaseline(opened.profileId, opened)).resolves.toEqual(baseline);
  const baselineRequest = app.requests.at(-1)!;
  expect(Object.fromEntries(new URLSearchParams(baselineRequest.query))).toEqual({ instanceId: opened.instanceId, claimId: opened.claimId });
  expect(baselineRequest.body).toBeUndefined();

  const stopping = sample<{ operationId: string }>('last_claim_waits_for_exit');
  app.respond('POST', `${profilePath}/stop`, 202, stopping);
  app.respond('GET', `${scope}/operations/${stopping.operationId}`, 200, sample('exited_while_upload_pending'));
  await workspace.stop(opened.profileId, opened);
  expect(app.requests.at(-2)?.body).toEqual({ instanceId: opened.instanceId, claimId: opened.claimId });
  expect(app.requests.at(-1)?.path).toBe(`${scope}/operations/${stopping.operationId}`);
  expect(app.requests.filter(({ path }) => path === `${profilePath}/start`)).toHaveLength(1);
});

it('reports an obsolete claim without sending a second or unscoped stop', async () => {
  const { spec, profilePath } = teamFixture();
  const client = await AppClient.connect(app.dir);
  const workspace = (await client.workspace(spec))!;
  const claim = sample<{ instanceId: string; claimId: string }>('baseline_claim_query_pair');
  app.respond('POST', `${profilePath}/stop`, 409, sample('stop_new_later_instance_is_unchanged'));
  await expect(workspace.stop(spec.profiles[0]!.id, claim)).rejects.toMatchObject({ code: 'team_instance_changed' });
  expect(app.requests.filter(({ method }) => method === 'POST').map(({ path, body }) => ({ path, body })))
    .toEqual([{ path: `${profilePath}/stop`, body: claim }]);
});

it('reports distinct start usages after a slot is reused and registers only approved paths', async () => {
  const { scope, context } = teamFixture();
  const runId = '00000000-0000-4000-8000-000000000010';
  const approvedRootId = '00000000-0000-4000-8000-000000000014';
  const runPath = `${scope}/runs/${runId}`;
  const approved = join(app.dir, 'output', 'trace.zip');
  const outside = join(app.dir, 'output-other', 'trace.zip');
  app.respond('POST', `${scope}/runs`, 201, {
    id: runId, approvedRoots: [{ approvedRootId, kind: 'root', path: join(app.dir, 'output') }],
  });
  app.respond('PATCH', runPath, 204);
  app.respond('POST', `${runPath}/signals`, 204);
  app.respond('POST', `${runPath}/attachments/register`, 201);
  const project = { name: 'checkout', use: { agilelynx: { envSpec: specPath, appDataDir: app.dir } } };
  const reporter = new AgilelynxReporter();
  const test = {
    id: 'case', titlePath: () => ['checkout', 'case'], location: { file: join(app.dir, 'case.spec.ts'), line: 1 },
    expectedStatus: 'passed', parent: { project: () => project }, outcome: () => 'flaky',
  };
  const usages = ['00000000-0000-4000-8000-000000000012', '00000000-0000-4000-8000-000000000013'];
  await reporter.onBegin({ projects: [project], rootDir: app.dir, workers: 1, version: '1.64.1' } as any,
    { suites: [{ project: () => project }], allTests: () => [test] } as any);
  for (const [retry, file] of [approved, outside].entries()) {
    reporter.onTestEnd(test as any, {
      status: retry === 0 ? 'failed' : 'passed', duration: 1, retry, parallelIndex: 0,
      attachments: [
        { name: 'trace', path: file, contentType: 'application/zip' },
        { name: 'agilelynx-meta', body: Buffer.from(JSON.stringify({
          accountContextId: context.accountContextId, runId, profileUsageId: usages[retry], mode: 'agilelynx',
        })) },
      ],
    } as any);
  }
  await expect(reporter.onEnd({ status: 'passed' } as any)).resolves.toBeUndefined();
  const body = app.requests.find(({ path }) => path === `${runPath}/signals`)?.body as {
    signals: Array<{ seq: number; parallelIndex: number; profileUsageId: string; attachments: { attachmentId: string }[] }>;
  };
  expect(body.signals.map((signal) => [signal.parallelIndex, signal.profileUsageId]))
    .toEqual([[0, usages[0]], [0, usages[1]]]);
  expect(body.signals[1]?.attachments[0]).not.toHaveProperty('path');
  const registrations = app.requests.filter(({ path }) => path === `${runPath}/attachments/register`);
  expect(registrations.map(({ body }) => body)).toEqual([{
    approvedRootId, path: approved, signalSeq: 0, attachmentId: body.signals[0]?.attachments[0]?.attachmentId,
  }]);
});

it('doctor prints Team 25 billing quotas when /billing is exposed', async () => {
  const vector = envSpecV2Vectors.vectors.find(({ valid }) => valid)!.value as EnvSpecV2;
  const context = sample<{ accountContextId: string; personalWorkspaceId: string }>('signed_in');
  const root = `/workspaces/${vector.workspaceId}`;
  app.respond('GET', '/status', 200, sample('handshake'));
  app.respond('GET', '/context', 200, context);
  app.respond('GET', `${root}/groups/${vector.groupId}/profile-access`, 200, {
    workspaceId: vector.workspaceId, groupId: vector.groupId, policyState: 'configured', canRun: true, deviceEligible: true,
  });
  app.respond('GET', `${root}/billing`, 200, {
    workspaceId: vector.workspaceId,
    planCode: 'team_25',
    billingStatus: 'active',
    quotas: {
      membersLimit: null,
      membersSoftCap: 200,
      profilesUsed: 4,
      profilesLimit: 25,
      concurrentLeasesUsed: 2,
      concurrentLeasesLimit: 5,
      attachmentBytesUsed: 1073741824,
      attachmentBytesReserved: 0,
      attachmentBytesLimit: 10737418240,
      reportRetentionSeconds: 2592000,
    },
  });
  const envFile = join(app.dir, 'team.env.json');
  writeFileSync(envFile, JSON.stringify(vector));
  vi.stubEnv('AGILELYNX_APP_DATA_DIR', app.dir);
  let stdout = '';
  const code = await main(['doctor', '--env', envFile], {
    stdin: new PassThrough(),
    stdout: { write: (s: string) => { stdout += s; } },
    stderr: { write: () => {} },
  });
  expect(code).toBe(1); // profile check skipped/fails without profiles mock; billing line still printed
  expect(stdout).toContain('团队配额：Team 25 · 档案 4/25 · 活跃租约 2/5 · 报告附件 1.0/10 GB（不限成员）');
});

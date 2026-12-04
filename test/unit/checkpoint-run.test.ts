import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { AppClient } from '../../src/client.js';
import { CHECKPOINT_VERSION, checkpointForClient, prepareCheckpointRun, readCheckpointChoice,
  type CheckpointRequest, type CheckpointStart } from '../../src/checkpoint-run.js';
import { startFakeApp } from '../fake-app.js';
import { captureForClient, CaptureRunState } from '../../src/failure-capture.js';
import { join } from 'node:path';

const source = readFileSync(new URL('../vectors/profile-checkpoints.vectors.json', import.meta.url));
const vectors = JSON.parse(source.toString('utf8')).vectors as { id: string; request: { body?: any };
  response: { status: number; body?: any; error?: string; headers?: Record<string, string> } }[];
const vector = (id: string) => vectors.find((item) => item.id === id)!;
const reply = (id: string) => {
  const { response } = vector(id);
  return { ...response, body: response.body ?? (response.error ? { error: { code: response.error } } : undefined),
    headers: new Headers(response.headers) };
};
const named = vector('admit-protected-named-start').request.body;
const profiles: { profileId: string; start: CheckpointStart }[] = named.profiles;
const run = named.run;
const choice = readCheckpointChoice(JSON.stringify({ kind: 'protected', authorization: 'fullProfile',
  starts: [{ profile: 'qa-a', start: profiles[0]!.start }] }))!;
const ordinary = readCheckpointChoice('{"kind":"ordinary","confirmation":"continueWithoutProtection","after":"namedStart"}')!;

it('consumes the fixed vector bytes and rejects ambiguous or unsigned local choices', () => {
  expect(createHash('sha256').update(source).digest('hex')).toBe('87f13b2d3cf7fa87066279b74da54fb04ae73be7c3594157e0d895d35ab391c7');
  expect(() => readCheckpointChoice('{"kind":"protected"}')).toThrow();
  expect(() => readCheckpointChoice('{"kind":"ordinary","after":"protection"}')).toThrow();
  expect(() => readCheckpointChoice('{"kind":"ordinary","kind":"protected","authorization":"fullProfile"}')).toThrow();
  expect(readCheckpointChoice(undefined)).toBeUndefined();
});

it.each(['old-app-required-protection', 'unknown-version-required-protection', 'a4-manual-only-protection'])(
  '%s leaves protected and desktop attempts without admission', async (id) => {
    const request: CheckpointRequest = vi.fn(async () => reply(id));
    await expect(prepareCheckpointRun({ request, choice, profiles, run, deadline: performance.now() + 500 }))
      .rejects.toMatchObject({ code: 'checkpoint_unavailable' });
    expect(request).toHaveBeenCalledTimes(1);
  });

it('waits for ready, confirming the exact named generation', async () => {
  const request = vi.fn<CheckpointRequest>()
    .mockResolvedValueOnce(reply('run-capability'))
    .mockResolvedValueOnce(reply('admit-protected-named-start'))
    .mockResolvedValueOnce(reply('poll-protected-ready'));
  const accepted = vi.fn();
  const ready = await prepareCheckpointRun({ request, choice, profiles, run, deadline: performance.now() + 900, accepted });
  expect(accepted).toHaveBeenCalledExactlyOnceWith(named.runId ?? vector('poll-protected-ready').response.body.runId);
  expect(request.mock.calls.map(([method, path]) => [method, path])).toEqual([
    ['GET', '/run-checkpoint-protection'], ['POST', '/run-checkpoint-protection'],
    ['GET', `/runs/${ready?.runId}/checkpoint-protection`],
  ]);
  expect(request.mock.calls[1]![2]).toMatchObject({ version: CHECKPOINT_VERSION, kind: 'protected',
    authorization: 'fullProfile', run, profiles });
  expect(ready?.profiles[0]?.generationId).toBe(vector('poll-protected-ready').response.body.profiles[0].generationId);
});

it('reuses the exact POST selection and rejects a changed generation before any worker can start', async () => {
  const ready = reply('poll-protected-ready');
  ready.body = { ...ready.body, profiles: [{ ...ready.body.profiles[0], generationId: '99999999-9999-4999-8999-999999999999' }] };
  const request = vi.fn<CheckpointRequest>()
    .mockResolvedValueOnce(reply('run-capability'))
    .mockRejectedValueOnce(new TypeError('lost response'))
    .mockResolvedValueOnce(reply('admit-protected-named-start'))
    .mockResolvedValueOnce(ready);
  await expect(prepareCheckpointRun({ request, choice, profiles, run, deadline: performance.now() + 900 }))
    .rejects.toMatchObject({ code: 'checkpoint_generation_changed' });
  expect(request.mock.calls[1]!.slice(0, 4)).toEqual(request.mock.calls[2]!.slice(0, 4));
  expect(request.mock.calls[1]![4]).toBeLessThan(request.mock.calls[2]![4]);
});

it('never falls back from desktop rejection and only an explicit ordinary attempt may use the base route', async () => {
  const desktop = readCheckpointChoice('{"kind":"protected","interaction":"desktop"}')!;
  const request = vi.fn<CheckpointRequest>().mockResolvedValueOnce(reply('desktop-run-capability'))
    .mockResolvedValueOnce(reply('desktop-run-cancel'));
  await expect(prepareCheckpointRun({ request, choice: desktop, profiles, run, deadline: performance.now() + 500 }))
    .rejects.toMatchObject({ code: 'checkpoint_run_cancelled' });
  expect(request.mock.calls[1]![3]).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
  const old: CheckpointRequest = vi.fn(async () => reply('old-app-interactive-confirmed-ordinary'));
  expect(await prepareCheckpointRun({ request: old, choice: ordinary, profiles: [], run, deadline: performance.now() + 500 }))
    .toBeUndefined();
});

it('counts the response body against the same absolute deadline and keeps discovery private', async () => {
  const app = await startFakeApp({ apiVersion: 3 });
  const context = { accountContextId: '22222222-2222-4222-8222-222222222222',
    personalWorkspaceId: '33333333-3333-4333-8333-333333333333', accountId: null };
  const path = `/workspaces/${context.personalWorkspaceId}/run-checkpoint-protection`;
  try {
    app.respond('GET', '/context', 200, context);
    app.intercept('GET', path, (_, response) => {
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      response.write('{');
    });
    const client = await AppClient.connect(app.dir);
    const transport = await client[checkpointForClient](await client.workspace(), performance.now() + 900);
    expect(JSON.stringify(transport).includes(app.token)).toBe(false);
    const before = performance.now();
    await expect(transport.request('GET', '/run-checkpoint-protection', undefined, false, before + 170))
      .rejects.toMatchObject({ code: 'app_timeout' });
    expect(performance.now() - before).toBeLessThan(550);
    expect(app.requests.filter((request) => request.path === path)).toHaveLength(1);
  } finally {
    await app.close();
  }
});

it('applies the caller deadline to the initial API3 context negotiation', async () => {
  const app = await startFakeApp({ apiVersion: 3 });
  try {
    app.intercept('GET', '/context', (_, response) => { response.writeHead(200).write('{'); });
    const before = performance.now();
    await expect(AppClient[checkpointForClient](app.dir, before + 180)).rejects.toMatchObject({ code: 'app_timeout' });
    expect(performance.now() - before).toBeLessThan(700);
    expect(app.requests.map(({ path }) => path)).toEqual(['/status', '/context']);
  } finally {
    await app.close();
  }
});

it('refuses a failed handshake even when its body claims API3', async () => {
  const app = await startFakeApp();
  try {
    app.respond('GET', '/status', 503, { version: '0.1.0', apiVersion: 3 });
    await expect(AppClient[checkpointForClient](app.dir, performance.now() + 800)).rejects.toMatchObject({ code: 'checkpoint_unavailable' });
    expect(app.requests.map(({ path }) => path)).toEqual(['/status']);
  } finally {
    await app.close();
  }
});

it('does not dispatch after discovery changes during context preflight', async () => {
  const app = await startFakeApp({ apiVersion: 3 });
  const context = { accountContextId: '22222222-2222-4222-8222-222222222222',
    personalWorkspaceId: '33333333-3333-4333-8333-333333333333', accountId: null };
  try {
    app.respond('GET', '/context', 200, context);
    const client = await AppClient.connect(app.dir);
    const transport = await client[checkpointForClient](await client.workspace(), performance.now() + 900);
    const preflight = app.holdResponse('GET', '/context');
    const pending = transport.request('POST', '/run-checkpoint-protection', {}, false, performance.now() + 900);
    const held = await preflight;
    app.rotateToken();
    held.reply(200, context);
    await expect(pending).rejects.toMatchObject({ code: 'local_scope_changed' });
    expect(app.requests.filter(({ method }) => method === 'POST').map(({ path }) => path)).toEqual([]);
  } finally {
    await app.close();
  }
});

it('retains the admitted run ID for interrupted cleanup if postflight context proof is cancelled', async () => {
  const app = await startFakeApp({ apiVersion: 3 });
  const context = { accountContextId: '22222222-2222-4222-8222-222222222222',
    personalWorkspaceId: '33333333-3333-4333-8333-333333333333', accountId: null };
  const path = `/workspaces/${context.personalWorkspaceId}/run-checkpoint-protection`;
  const accepted = vi.fn();
  const cancel = new AbortController();
  try {
    app.respond('GET', '/context', 200, context);
    app.respond('GET', path, 200, { version: CHECKPOINT_VERSION });
    const held = new Promise<Awaited<ReturnType<typeof app.holdResponse>>>((resolve) => {
      app.intercept('POST', path, (_, response) => {
        resolve(app.holdResponse('GET', '/context'));
        response.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify(vector('admit-protected-named-start').response.body));
      });
    });
    const client = await AppClient[checkpointForClient](app.dir, performance.now() + 900);
    const transport = await client[checkpointForClient](await client.workspace(), performance.now() + 900);
    const pending = prepareCheckpointRun({ request: (method, path, body, desktop, deadline, observe) =>
      transport.request(method, path, body, desktop, deadline, { cancel: cancel.signal, observe }),
      choice, profiles, run, deadline: performance.now() + 900, signal: cancel.signal, accepted });
    const postflight = await held;
    cancel.abort();
    postflight.reply(200, context);
    await expect(pending).rejects.toMatchObject({ code: 'checkpoint_run_cancelled' });
    expect(accepted).toHaveBeenCalledExactlyOnceWith(vector('poll-protected-ready').response.body.runId);
  } finally {
    await app.close();
  }
});

it('uses a separate request key and desktop confirmation for an explicitly ordinary choice', async () => {
  const ordinaryDesktop = readCheckpointChoice('{"kind":"ordinary","interaction":"desktop","after":"namedStart"}')!;
  const request = vi.fn<CheckpointRequest>().mockResolvedValueOnce(reply('desktop-run-capability'))
    .mockResolvedValueOnce(reply('desktop-run-dismiss')).mockResolvedValueOnce(reply('desktop-run-capability'))
    .mockResolvedValueOnce(reply('desktop-run-ordinary-explicit-confirmation'));
  const desktop = readCheckpointChoice('{"kind":"protected","interaction":"desktop"}')!;
  const deadline = performance.now() + 500;
  await expect(prepareCheckpointRun({ request, choice: desktop, profiles, run, deadline })).rejects.toMatchObject({ code: 'checkpoint_run_dismissed' });
  const ready = await prepareCheckpointRun({ request, choice: ordinaryDesktop, profiles: [], run, deadline });
  expect(ready?.decision).toBe('ordinaryConfirmed');
  const posted = request.mock.calls.filter(([method]) => method === 'POST');
  expect(posted[0]![2]).toMatchObject({ kind: 'protected' });
  expect(posted[1]![2]).toMatchObject({ kind: 'ordinary', confirmation: 'continueWithoutProtection', after: 'namedStart' });
  expect(posted[1]![2]).not.toMatchObject({ requestId: (posted[0]![2] as { requestId: string }).requestId });
  expect(posted.every((call) => call[3])).toBe(true);
});

it('still sends the protected start if M3 loses authority during preflight, with no M3 extension or usage', async () => {
  const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const app = await startFakeApp({ apiVersion: 3 });
  const context = { accountContextId: uid(1), personalWorkspaceId: uid(2), accountId: null };
  const startPath = `/workspaces/${uid(2)}/profiles/${uid(3)}/start`;
  try {
    app.respond('GET', '/context', 200, context);
    app.respond('POST', startPath, 200, { cdpReady: true, cdpEndpoint: 'http://127.0.0.1:9222', kernelBuild: 0,
      chromiumVersion: '152.0', warnings: [], instanceId: uid(4), claimId: uid(5), profileId: uid(3), profileUsageId: null,
      stateRevision: null, failureCapture: { usageId: uid(6), expiresAt: Math.floor(Date.now() / 1000) + 60 } });
    const client = await AppClient.connect(app.dir);
    const scope = (await client.workspace())!;
    const state = new CaptureRunState(join(app.dir, 'm3-closed'));
    const capture = (await client[captureForClient](state, scope))!;
    const checkpoint = await client[checkpointForClient](scope, performance.now() + 900);
    const preflight = app.holdResponse('GET', '/context');
    const binding = { runId: uid(7), project: 'fixture', parallelIndex: 0 };
    const starting = scope.start(uid(3), {}, binding, { client: capture, deadline: performance.now() + 900,
      launch: { ...binding, launchId: uid(8), captureId: uid(9), workerIndex: 0 } }, { client: checkpoint, protected: true });
    const held = await preflight;
    state.close();
    held.reply(200, context);
    const result = await starting;
    const starts = app.requests.filter(({ method, path }) => method === 'POST' && path === startPath);
    expect(starts.map(({ body }) => body)).toEqual([{ ...binding, attemptId: uid(8), checkpointProtection: CHECKPOINT_VERSION }]);
    expect(result).not.toHaveProperty('failureCapture');
  } finally {
    await app.close();
  }
});

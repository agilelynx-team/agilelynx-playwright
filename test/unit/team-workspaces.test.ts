import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppClient } from '../../src/client.js';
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

  expect(await openPersonalWorker(1)).toHaveProperty('error');
  expect(app.requests.map(({ method, path }) => [method, path])).toEqual([
    ['GET', '/status'],
  ]);
});

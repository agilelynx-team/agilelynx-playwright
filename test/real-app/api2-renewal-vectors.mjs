import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AgilelynxError, AppClient } from '@agilelynx/playwright';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const [vectorPath, expectedSha] = process.argv.slice(2);
assert(vectorPath && /^[a-f0-9]{64}$/.test(expectedSha ?? ''), 'pass the fixed vector path and SHA-256');
const bytes = await readFile(vectorPath);
assert.equal(createHash('sha256').update(bytes).digest('hex'), expectedSha);
const vectors = JSON.parse(bytes.toString('utf8'));
assert.equal(vectors.length, 14, 'unexpected vector count');
assert.equal(new Set(vectors.map(({ case: name }) => name)).size, 14, 'duplicate vector names');

const licensePath = '/api/v1/license';
const startPath = /^\/api\/v1\/profiles\/([a-f0-9-]+)\/start$/;
const firstStart = vectors.find(({ method }) => method === 'POST');
const profile = { id: startPath.exec(firstStart.path)[1], name: 'Renewal fixture', kernelMajor: 152, running: false, hasBaseline: false };
const cases = new Map(vectors.map((row) => [row.case, row]));
const cli = join(dirname(require.resolve('@agilelynx/playwright')), 'cli.js');
const playwright = require.resolve('@playwright/test/cli');
const directory = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), '.api2-renewal-'));
const token = randomUUID();
let replay;
let hits = [];
const supporting = {
  '/api/v1/status': { apiVersion: 2, version: 'vector-replay' },
  '/api/v1/profiles': [profile],
  '/api/v1/kernels': [{ major: 152, build: 7, chromiumVersion: '152.0.7000.1', source: 'dev', supportEnds: null }],
  '/api/v1/profile-access': {
    schemaVersion: 1, scope: 'device_local_library', generation: 0, selectionRevision: 0,
    state: 'authorized', limit: { kind: 'unlimited' }, used: 1, reserved: 0, canCreate: true,
    selectedProfileIds: [profile.id],
    profiles: [{ id: profile.id, selected: true, canStart: true, reason: null, occupied: false }],
  },
};
const server = createServer((request, response) => {
  const { method, url } = request;
  request.resume();
  hits.push(`${method} ${url}`);
  if (url !== '/api/v1/status' && request.headers.authorization !== `Bearer ${token}`) {
    response.writeHead(401).end();
  } else if (method === replay?.method && url === replay?.path) {
    response.writeHead(replay.status, { 'content-type': replay.contentType }).end(replay.body);
  } else if (method === 'GET' && Object.hasOwn(supporting, url)) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(supporting[url]));
  } else {
    response.writeHead(404).end();
  }
});
const ready = once(server, 'listening');
server.listen(0, '127.0.0.1');

const licenseExpected = {
  rollback: [30300, false, 'anonymous'],
  same_library_restart: [30300, false, 'anonymous'],
  deadline: [undefined, false, 'anonymous'],
  second_rollback: [undefined, false, 'anonymous'],
  before_verify: [40060, true, 'anonymous'],
  after_verify_while_old_request_waits: [undefined, false, 'account'],
  after_late_401: [undefined, false, 'account'],
};
const errorsExpected = {
  initial_503: [503, 'service_unavailable', 300],
  rollback_retry_300: [503, 'service_unavailable', 300],
  restart_retry_1: [503, 'service_unavailable', 1],
  next_request_after_expiry: [503, 'service_unavailable', 300],
  registration_required: [409, 'registration_required', undefined],
  late_401: [502, 'other', undefined],
  new_account_reaches_issuer: [503, 'service_unavailable', 300],
};
const expectedHints = {
  registration_required: '打开 Agilelynx 应用侧栏底部的账号注册以继续',
  other: '详情见应用日志',
};
const expectedHit = () => `${replay.method} ${replay.path}`;
const note = (check, data) => console.log(JSON.stringify({ check, ...data }));

try {
  await ready;
  await writeFile(join(directory, 'api_port'), String(server.address().port), { mode: 0o600 });
  await writeFile(join(directory, 'api_token'), token, { mode: 0o600 });
  const env = { ...process.env, AGILELYNX_APP_DATA_DIR: directory,
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
  for (const key of ['AGILELYNX_ENV', 'PWDEBUG', 'NODE_OPTIONS', 'DEBUG']) delete env[key];

  const client = await AppClient.connect(directory);
  assert.equal(client.apiVersion, 2);
  for (const row of vectors) {
    replay = row;
    hits = [];
    assert.equal(row.contentType, 'application/json');
    if (Object.hasOwn(licenseExpected, row.case)) {
      const [retryAt, needsRegistration, mode] = licenseExpected[row.case];
      assert.equal(row.method, 'GET');
      assert.equal(row.status, 200);
      assert.equal(row.path, licensePath);
      const result = await client.license();
      assert.deepEqual(result, JSON.parse(row.body));
      assert.equal(Object.hasOwn(result, 'retryAt'), retryAt !== undefined);
      assert.deepEqual([result.retryAt, result.needsRegistration, result.mode], [retryAt, needsRegistration, mode]);
      note('license-replay', { case: row.case, retryAtPresent: retryAt !== undefined, retryAt, needsRegistration, mode });
    } else {
      const [status, reason, retryAfter] = errorsExpected[row.case];
      assert.equal(row.method, 'POST');
      assert.equal(row.status, status);
      assert.equal(row.path, firstStart.path);
      const hint = retryAfter === undefined ? expectedHints[reason] : `${retryAfter} 秒后重试`;
      const source = JSON.parse(row.body).error;
      await assert.rejects(client.start(profile.id, { headless: true }), (error) => {
        assert(error instanceof AgilelynxError);
        assert.deepEqual([error.code, error.reason, error.retryAfter, error.hint, error.message],
          ['ticket_unavailable', reason, retryAfter, hint, source.message]);
        return true;
      });
      note('start-error-replay', { case: row.case, status, reason, retryAfter, hint, requests: 1 });
    }
    assert.deepEqual(hits, [expectedHit()], 'client must make a single vector request');
  }
  assert.deepEqual(JSON.parse(cases.get('after_verify_while_old_request_waits').body),
    JSON.parse(cases.get('after_late_401').body));
  assert.equal(cases.get('after_verify_while_old_request_waits').body, cases.get('after_late_401').body,
    'late issuer result must not change the account license response bytes');

  for (const name of ['before_verify', 'after_verify_while_old_request_waits', 'after_late_401']) {
    replay = cases.get(name);
    hits = [];
    const before = name === 'before_verify';
    const output = await run(process.execPath, [cli, 'doctor'], { cwd: directory, env, timeout: 10000 })
      .then((value) => ({ ...value, code: 0 }), (error) => {
        if (error.code === 1) return error;
        throw error;
      });
    assert.equal(output.code, Number(before));
    assert.equal(output.stdout.includes('账号注册以继续'), before);
    assert(output.stdout.includes(before ? '✗ 授权票：mode=anonymous' : '✓ 授权票：mode=account'));
    assert.equal(hits.filter((key) => key === expectedHit()).length, 1);
    assert(hits.every((key) => key.startsWith('GET ')), 'doctor must be read-only');
    note('doctor-replay', { case: name, exit: output.code, licensePassed: !before, writes: 0 });
  }

  await writeFile(join(directory, 'playwright.config.mjs'), `
    import { defineConfig } from '@agilelynx/playwright';
    export default defineConfig({
      testMatch: 'late.spec.mjs', workers: 1, retries: 0, reporter: 'list',
      use: { agilelynx: { envSpec: './env.json', fallback: 'playwright', headless: true } },
    });
  `);
  await writeFile(join(directory, 'env.json'), JSON.stringify({ version: 1, name: 'renewal-replay',
    kernelMajor: profile.kernelMajor, profiles: [profile.name] }));
  await writeFile(join(directory, 'late.spec.mjs'), `
    import { test } from '@agilelynx/playwright';
    import { writeFile } from 'node:fs/promises';
    test('must stop before entering the body', async ({ agilelynxSession }) => {
      await writeFile('body-ran', agilelynxSession.mode);
    });
  `);
  replay = cases.get('late_401');
  hits = [];
  const refused = await run(process.execPath, [playwright, 'test'], { cwd: directory, env, timeout: 20000 })
    .then((value) => ({ ...value, code: 0 }), (error) => {
      if (error.code === 1) return error;
      throw error;
    });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /ticket_unavailable：详情见应用日志/);
  assert(refused.stdout.includes(JSON.parse(replay.body).error.message));
  assert(!/未使用 Agilelynx|账号注册以继续/.test(refused.stdout + refused.stderr));
  await assert.rejects(access(join(directory, 'body-ran')), { code: 'ENOENT' });
  assert.deepEqual(hits.filter((key) => key.startsWith('POST ')), [expectedHit()]);
  note('real-package-fixture-replay', { case: 'late_401', exit: 1, starts: 1, fallback: false, enteredTestBody: false });
} finally {
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  await rm(directory, { recursive: true, force: true });
}

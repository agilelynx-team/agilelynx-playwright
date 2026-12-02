// Run in an independent package consumer. This deliberately holds local HTTP responses for ~245 s.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const playwright = require.resolve('@playwright/test/cli');
const mode = process.argv[2];
assert(['old','candidate'].includes(mode), 'pass old or candidate');
const root = await mkdtemp(join(dirname(fileURLToPath(import.meta.url)), '.baseline-budget-'));
const token = randomUUID();
const calls = [];
const pending = new Set();
const first = { error: { code: 'keychain_timeout', message: 'Synthetic start credential timeout' } };
const baseline = { error: { code: 'keychain_timeout', message: 'Synthetic baseline credential timeout' } };
let port;
let starts = 0;
let stopFinished = false;
const delayed = (response, ms, status, body) => {
  const timer = setTimeout(() => {
    pending.delete(timer);
    if (response.destroyed) return;
    if (status === 204) return response.writeHead(status).end();
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  }, ms);
  pending.add(timer);
};
const server = createServer((request, response) => {
  const path = request.url;
  request.resume();
  if (path === '/api/v1/status') {
    return delayed(response, 0, 200, { apiVersion: 2, version: 'baseline-budget-simulation' });
  }
  if (request.headers.authorization !== 'Bearer ' + token) return response.writeHead(401).end();
  if (path === '/api/v1/profiles') {
    return delayed(response, 0, 200, [{ id: 'p-a', name: 'QA baseline', kernelMajor: 152,
      running: false, hasBaseline: true }]);
  }
  calls.push(request.method + ' ' + path);
  if (path === '/api/v1/profiles/p-a/start' && request.method === 'POST') {
    if (++starts === 1) return delayed(response, 73500, 503, first);
    return delayed(response, 73500, 200, { cdpReady: true, cdpEndpoint: 'http://127.0.0.1:' + port,
      warnings: [], kernelBuild: 1, chromiumVersion: '152.0.7977.140' });
  }
  if (path === '/api/v1/profiles/p-a/baseline' && request.method === 'GET') {
    return delayed(response, 48500, 503, baseline);
  }
  if (path === '/api/v1/profiles/p-a/stop' && request.method === 'POST') {
    response.once('finish', () => { stopFinished = true; });
    return delayed(response, 48500, 204);
  }
  response.writeHead(404).end();
});
const ready = once(server, 'listening');
server.listen(0, '127.0.0.1');

try {
  await ready;
  port = server.address().port;
  await writeFile(join(root, 'api_port'), String(port), { mode: 0o600 });
  await writeFile(join(root, 'api_token'), token, { mode: 0o600 });
  await writeFile(join(root, 'env.json'), JSON.stringify({ version: 1, name: 'baseline',
    kernelMajor: 152, profiles: ['QA baseline'] }));
  await writeFile(join(root, 'playwright.config.mjs'), `
    import { defineConfig } from '@agilelynx/playwright';
    export default defineConfig({
      testMatch: 'baseline.spec.mjs', workers: 1, retries: 0, reporter: 'list',
      use: { agilelynx: { envSpec: './env.json', freshStorage: true, fallback: 'playwright', headless: true } },
    });
  `);
  await writeFile(join(root, 'baseline.spec.mjs'), `
    import { test } from '@agilelynx/playwright';
    import { writeFile } from 'node:fs/promises';
    test('must fail before the test body', async ({ agilelynxSession }) => {
      await writeFile('body-ran', agilelynxSession.mode);
    });
  `);
  const env = { ...process.env, AGILELYNX_APP_DATA_DIR: root,
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
  for (const key of ['AGILELYNX_ENV','NODE_OPTIONS','DEBUG','PWDEBUG']) delete env[key];
  const begin = performance.now();
  const result = await run(process.execPath, [playwright, 'test'], { cwd: root, env, timeout: 320000 })
    .then((output) => ({ ...output, code: 0 }), (error) => {
      if (error.code === 1) return error;
      throw error;
    });
  const elapsedMs = Math.round(performance.now() - begin);
  assert.equal(result.code, 1);
  assert.deepEqual(calls, ['POST /api/v1/profiles/p-a/start', 'POST /api/v1/profiles/p-a/start',
    'GET /api/v1/profiles/p-a/baseline', 'POST /api/v1/profiles/p-a/stop']);
  await assert.rejects(access(join(root, 'body-ran')), { code: 'ENOENT' });
  const text = result.stdout + result.stderr;
  const workerTimedOut = /Fixture "agilelynxSession" timeout of 240000ms exceeded/i.test(text);
  const baselineError = /Synthetic baseline credential timeout/.test(text) &&
    /keychain_timeout：应用在等系统钥匙串授权/.test(text);
  const fallback = /未使用 Agilelynx/.test(text);
  assert(!fallback);
  if (mode === 'old') assert(workerTimedOut && !baselineError, 'expected the old fixture timeout to hide the baseline error');
  else assert(!workerTimedOut && baselineError && stopFinished && elapsedMs > 240000 && elapsedMs < 290000,
    'expected the revised fixture to preserve the baseline error and complete stop');
  console.log(JSON.stringify({ check: 'simulated-fixture-budget', mode, childExit: result.code, elapsedMs,
    startRequests: starts, baselineRequests: 1, stopRequests: 1, stopFinished, workerTimedOut, baselineError, fallback }));
} finally {
  for (const timer of pending) clearTimeout(timer);
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
  await rm(root, { recursive: true, force: true });
}

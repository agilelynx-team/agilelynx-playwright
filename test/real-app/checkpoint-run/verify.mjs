import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { AppClient } from '@agilelynx/playwright';

const options = parseArgs({ options: Object.fromEntries(
  ['app-bin', 'kernel', 'witness', 'node', 'playwright-cli'].map(key => [key, { type: 'string' }]),
) }).values;
for (const name of ['app-bin', 'kernel', 'witness', 'node', 'playwright-cli']) options[name] = await realpath(options[name]);
const local = (name) => fileURLToPath(new URL(name, import.meta.url));
const sha256 = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');
const log = (check, values) => console.log(JSON.stringify({ check, ...values }));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGILELYNX_') &&
  !key.startsWith('A5_') && !key.startsWith('PLAYWRIGHT_') && !key.startsWith('PW_') && key !== 'NODE_OPTIONS'));
const stop = new AbortController();
const interrupt = () => stop.abort(new Error('A5 verification interrupted'));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, interrupt);
const budget = (ms) => AbortSignal.any([stop.signal, AbortSignal.timeout(ms)]);
const scratch = await mkdtemp(join(tmpdir(), 'agilelynx-package-a5-'));
const site = createServer((_request, response) => response.writeHead(200, {
  'content-type': 'text/html', 'cache-control': 'no-store',
}).end('<!doctype html><title>A5 real checkpoint browser</title>'));
let host;
let activeConsumer;
let appOrigin;
let verified = false;

function launch(binary, args, childEnv, stdio, detached = false) {
  const child = spawn(binary, args, { stdio, env: childEnv, cwd: local('.'), detached });
  const closed = once(child, 'close').then(([code, signal]) => ({ code, signal }), error => ({ error: error.code }));
  return { child, closed };
}

async function terminate(owned, grace) {
  if (!owned) return undefined;
  if (owned.child.exitCode === null && owned.child.signalCode === null) owned.child.kill('SIGTERM');
  const deadline = setTimeout(() => owned.child.kill('SIGKILL'), grace);
  try { return await owned.closed; } finally { clearTimeout(deadline); }
}

async function until(check, ms, message) {
  const deadline = performance.now() + ms;
  do {
    const result = await check();
    if (result) return result;
    await delay(60, undefined, { signal: stop.signal });
  } while (performance.now() < deadline);
  assert.fail(message);
}

function one(rows, event) {
  const found = rows.filter(row => row.event === event);
  assert.equal(found.length, 1, event);
  return found[0];
}

async function main() {
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  const root = join(scratch, 'host');
  await mkdir(root, { mode: 0o700 });
  host = launch(options['app-bin'], ['serve-checkpoint-fixture', '--root', root, '--kernel', options.kernel],
    env, 'ignore');
  const data = join(root, 'desktop', 'data');
  const client = await until(async () => {
    assert.equal(host.child.exitCode, null, 'owned App exited before publishing discovery');
    return AppClient.connect(data, { timeoutMs: 500 }).catch(() => undefined);
  }, 150_000, 'owned App discovery did not become ready');
  assert.equal(client.apiVersion, 3);
  const fixture = JSON.parse(await readFile(join(data, 'checkpoint_fixture.json'), 'utf8'));
  assert.equal(fixture.version, 'checkpoint-consumer-host-v1');
  assert.deepEqual(fixture.kernel, { major: 152, build: 0, version: '152.0.7977.140' });
  const scope = await client.workspace();
  assert.equal(scope.workspaceId, fixture.workspaceId);
  assert.equal(scope.groupId, undefined);
  const profiles = await scope.profiles();
  assert.equal(profiles.length, 2);
  for (const profile of profiles) {
    assert.equal(profile.running, false);
    assert.equal(profile.kernelMajor, fixture.kernel.major);
  }
  const named = profiles.find(({ id }) => id === fixture.named.profileId);
  const noCut = profiles.find(({ id }) => id === fixture.noCut.profileId);
  assert(named && noCut && named.id !== noCut.id);

  const port = (await readFile(join(data, 'api_port'), 'utf8')).trim();
  assert(/^\d{1,5}$/.test(port));
  appOrigin = 'http://127.0.0.1:' + port;
  const bearer = (await readFile(join(data, 'api_token'), 'utf8')).trim();
  const headers = { Authorization: 'Bearer ' + bearer, 'X-Agilelynx-Context': scope.contextId };
  const workspace = '/api/v1/workspaces/' + scope.workspaceId;
  const observation = '/__fixture/checkpoints/v1/workspaces/' + scope.workspaceId;
  const namedPath = workspace + '/profiles/' + named.id;
  const grant = await access(join(data, 'failure_capture_grant')).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  assert.equal(grant, false, 'A5 fixture should not publish M3 authorization');
  const status = await client.status();
  assert.equal(status.capabilities, undefined);

  async function request(path, { status = 200, method = 'GET', body, withHeaders = headers } = {}) {
    const response = await fetch(appOrigin + path, { method,
      headers: body ? { ...withHeaders, 'Content-Type': 'application/json' } : withHeaders,
      body: body && JSON.stringify(body), signal: budget(45_000) });
    assert([status].flat().includes(response.status), method + ' ' + path + ' HTTP ' + response.status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  }

  async function operation(input) {
    const base = namedPath + '/checkpoint-operations';
    const operationId = randomUUID();
    await request(base, { method: 'POST', status: [200, 202], body: { ...input, operationId } });
    return until(async () => {
      const view = await request(base + '/' + operationId, { status: [200, 202] });
      if (view.status === 'pending') return undefined;
      assert.equal(view.status, 'succeeded', view.error?.code);
      return view;
    }, 45_000, 'managed checkpoint operation did not settle');
  }
  async function managedCut() {
    const opened = await operation({ action: 'openManaged' });
    await operation({ action: 'stopManaged', instanceId: opened.instanceId });
  }
  const spawns = async () => (await request(observation + '/starts')).personalSpawns;
  const historical = async (run, generation = fixture.named.generationId) => {
    const report = await request(observation + '/reports/' + run);
    assert.equal(report.runId, run);
    assert.deepEqual(report.checkpointProtection, { decision: 'protected', status: 'finished', profiles: [{
      profileId: named.id, source: 'named', generationId: generation, availability: 'retained',
    }] });
  };
  const workspaces = await request('/api/v1/workspaces');
  assert.deepEqual(workspaces.map(({ id, kind }) => ({ id, kind })), [{ id: scope.workspaceId, kind: 'personal' }]);
  assert.equal((await request(namedPath + '/checkpoints')).cutStatus, 'recorded');
  assert.equal((await request(workspace + '/profiles/' + noCut.id + '/checkpoints')).cutStatus, 'unproven');
  assert.equal((await request(observation + '/starts', { status: 401, withHeaders: {} })).error.code, 'unauthorized');
  assert.equal((await request(observation + '/starts', { status: 403, withHeaders: {
    ...headers, 'X-Agilelynx-Context': randomUUID(),
  } })).error.code, 'local_scope_changed');
  assert.equal(await spawns(), 1);
  log('fixture', { api: client.apiVersion, team: false, personalContext: true, workspaces: workspaces.length, cutStates: ['recorded', 'unproven'],
    unauthorizedObservation: 401, wrongContextObservation: 403, bootstrapSpawns: 1, m3Grant: grant, kernel: fixture.kernel,
    appSha256: await sha256(options['app-bin']), kernelSha256: await sha256(options.kernel), witnessSha256: await sha256(options.witness) });

  async function run(phase, profile, start, { desktop = false, denial, failed = false,
    generation = fixture.named.generationId, marker = { before: false, after: false } } = {}) {
    stop.signal.throwIfAborted();
    const before = await spawns();
    const profileDir = join(root, 'desktop', 'local', 'profiles', profile.id);
    const profileInode = async () => stat(profileDir, { bigint: true }).then(item => String(item.ino), error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    const beforeInode = await profileInode();
    const work = join(scratch, phase);
    await mkdir(work, { mode: 0o700 });
    const envSpec = join(work, 'env.json');
    const wire = join(work, 'wire.jsonl');
    const browserFile = join(work, 'browser.json');
    await writeFile(envSpec, JSON.stringify({ version: 1, name: 'Real A5', kernelMajor: fixture.kernel.major,
      profiles: [profile.name] }), { mode: 0o600 });
    const choice = { kind: 'protected', ...(desktop ? { interaction: 'desktop' } : { authorization: 'fullProfile' }),
      starts: [{ profile: profile.name, start }] };
    const childEnv = { ...env, AGILELYNX_APP_DATA_DIR: data, AGILELYNX_ENV: envSpec,
      AGILELYNX_CHECKPOINT_RUN: JSON.stringify(choice), PLAYWRIGHT_JSON_OUTPUT_FILE: join(work, 'playwright.json'),
      NODE_OPTIONS: '--import=' + pathToFileURL(local('observe.mjs')).href,
      A5_PHASE: phase, A5_APP_ORIGIN: appOrigin, A5_WORKSPACE: scope.workspaceId, A5_CONTEXT: scope.contextId,
      A5_OUTPUT: join(work, 'output'), A5_WIRE: wire, A5_BROWSER_EVIDENCE: browserFile,
      A5_PROFILE_DIR: profileDir,
      A5_PROFILE: profile.id, A5_BUILD: String(fixture.kernel.build), A5_BROWSER_VERSION: fixture.kernel.version,
      A5_KERNEL: options.kernel, A5_WITNESS: options.witness, A5_HOST_PID: String(host.child.pid),
      A5_SITE: 'http://127.0.0.1:' + site.address().port };
    activeConsumer = launch(options.node, [options['playwright-cli'], 'test', '--config', local('playwright.config.ts')],
      childEnv, ['ignore', 'ignore', 'ignore'], true);
    let forced;
    const onAbort = () => {
      if (forced) return;
      const { child } = activeConsumer;
      child.kill('SIGTERM');
      forced = setTimeout(() => {
        if (!child.pid) return;
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      }, 10_000);
    };
    const deadline = setTimeout(onAbort, 135_000);
    stop.signal.addEventListener('abort', onAbort, { once: true });
    let exit;
    try { exit = await activeConsumer.closed; } finally {
      clearTimeout(deadline);
      clearTimeout(forced);
      stop.signal.removeEventListener('abort', onAbort);
      activeConsumer = undefined;
    }
    const rows = (await readFile(wire, 'utf8')).trim().split('\n').map(JSON.parse);
    const report = JSON.parse(await readFile(join(work, 'playwright.json'), 'utf8'));
    const browser = await readFile(browserFile, 'utf8').then(JSON.parse, error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    const after = await spawns();
    const afterInode = await profileInode();
    // Emit only selected fields and wire metadata before checking expectations so failures are reproducible.
    log('phase', { phase, exit, before, after, beforeInode, afterInode, browser, stats: {
      expected: report.stats.expected, unexpected: report.stats.unexpected, skipped: report.stats.skipped,
    }, checkpointError: denial ? JSON.stringify(report).includes(denial.code) : undefined, rows });
    assert.deepEqual(exit, { code: denial || failed ? 1 : 0, signal: null });
    assert.equal(report.stats.expected, denial || failed ? 0 : 1);
    assert.equal(report.stats.unexpected, denial || failed ? 1 : 0);
    assert.equal(report.stats.skipped, 0);
    const reporter = one(rows, 'reporter');
    assert.equal(reporter.state, denial || failed ? 'failed' : 'passed');
    assert(reporter.elapsedMs >= 0 && reporter.elapsedMs <= 5000, 'reporter onEnd exceeded 5s');
    assert(rows.some(row => row.event === 'version' && row.http === 200 && row.api === 3 && row.team === false));
    assert(rows.some(row => row.event === 'context' && row.http === 200 && row.matched));
    assert.deepEqual(one(rows, 'capability'), { event: 'capability', method: 'GET', scoped: true, http: 200,
      version: 'checkpoint-run-v1', desktop: false });
    assert(!rows.some(row => row.event === 'unexpected-route'), 'package called an unprotected run or an unexpected route');
    assert(rows.every(row => !['admission', 'start-before', 'start-result', 'stop', 'signals', 'finish', 'run-metadata'].includes(row.event) ||
      row.scoped), 'package used another context or workspace');
    const admissions = rows.filter(row => row.event === 'admission');
    if (denial) {
      assert.equal(browser, null);
      assert.equal(after, before);
      assert.equal(afterInode, beforeInode);
      assert(!rows.some(row => ['start-before', 'start-result', 'stop', 'signals', 'finish', 'run-metadata'].includes(row.event)));
      assert(JSON.stringify(report).includes(denial.code), 'Playwright result lost the exact checkpoint error');
      if (desktop) assert.deepEqual(admissions, []);
      else {
        assert.equal(admissions.length, 1);
        assert.equal(admissions[0].http, denial.http);
        assert.equal(admissions[0].error, denial.code);
        assert.equal(admissions[0].native, before);
        assert.deepEqual(admissions[0].selected, [{ profileId: profile.id, start }]);
      }
      return undefined;
    }
    assert(browser && browser.slot === 0 && browser.version === fixture.kernel.version);
    assert.deepEqual(browser.marker, marker, 'actual restored localStorage marker');
    assert.equal(after, before + 1);
    assert.equal(admissions.filter(row => row.method === 'POST').length, 1);
    assert.deepEqual(admissions[0].selected, [{ profileId: profile.id, start }]);
    const ready = admissions.at(-1);
    assert.equal(ready.state, 'ready');
    assert.equal(ready.http, 200);
    assert.equal(ready.decision, 'protected');
    assert.match(ready.run, /^[0-9a-f-]{36}$/);
    assert(beforeInode && ready.inode && ready.inode !== beforeInode, 'ready did not publish a replacement working directory');
    assert.equal(afterInode, ready.inode);
    assert(admissions.every(row => row.native === before && row.run === ready.run && row.generation === generation));
    const startBefore = one(rows, 'start-before');
    assert(rows.indexOf(ready) < rows.indexOf(startBefore), 'package requested browser start before admission was ready');
    assert.deepEqual({ ...startBefore, attempt: undefined }, { event: 'start-before', scoped: true, profile: profile.id,
      run: ready.run, attempt: undefined, index: 0, project: 'checkpoint', protection: 'checkpoint-run-v1',
      capture: false, native: before, inode: ready.inode });
    assert.match(startBefore.attempt, /^[0-9a-f-]{36}$/);
    const started = one(rows, 'start-result');
    assert.equal(started.http, 200);
    assert.equal(started.profile, profile.id);
    assert.equal(started.build, fixture.kernel.build);
    assert.equal(started.cdpReady, true);
    assert.equal(started.captureUsage, false);
    assert.equal(started.native, after);
    const stopped = one(rows, 'stop');
    assert.equal(stopped.http, 202);
    assert.equal(stopped.profile, profile.id);
    assert.match(started.instance, /^[0-9a-f]{64}$/);
    assert.match(started.claim, /^[0-9a-f]{64}$/);
    assert.equal(stopped.claim, started.claim);
    assert.equal(stopped.instance, started.instance);
    assert.match(stopped.operation, /^[0-9a-f-]{36}$/);
    const operation = await until(async () => {
      const result = await request(workspace + '/operations/' + stopped.operation, { status: [200, 202] });
      return result.status === 'pending' ? undefined : result;
    }, 10_000, 'package stop did not finish');
    assert.equal(operation.status, 'succeeded');
    await until(() => {
      try { process.kill(browser.pid, 0); } catch (error) { if (error.code === 'ESRCH') return true; throw error; }
      return false;
    }, 5000, 'owned CDP process remained after stop');
    assert.equal((await scope.profiles()).find(({ id }) => id === profile.id).running, false);
    const state = failed ? 'failed' : 'passed';
    assert.deepEqual(one(rows, 'signals'), { event: 'signals', method: 'POST', scoped: true, http: 204, run: ready.run,
      states: [state] });
    assert.deepEqual(one(rows, 'finish'), { event: 'finish', method: 'PATCH', scoped: true, http: 204, run: ready.run, state });
    if (failed) assert(JSON.stringify(report).includes('a5-deliberate-failure'));
    await historical(ready.run, generation);
    log('stopped', { phase, operation: operation.status, browserExited: true, history: 'retained', run: ready.run,
      generation });
    return ready.run;
  }

  const namedStart = { kind: 'named', name: fixture.named.name };
  await run('no-cut', noCut, { kind: 'current' }, { denial: { http: 409, code: 'checkpoint_stop_unproven' } });
  await run('missing-named', named, { kind: 'named', name: 'absent synthetic checkpoint' }, {
    denial: { http: 404, code: 'checkpoint_not_found' },
  });
  await run('desktop-unavailable', named, namedStart, { desktop: true, denial: { code: 'checkpoint_run_desktop_unavailable' } });
  const passed = await run('named-passed', named, namedStart, { marker: { before: false, after: true } });
  await managedCut();
  const markerName = 'A5 has synthetic marker';
  const markerCheckpoint = await operation({ action: 'create', name: markerName });
  assert.notEqual(markerCheckpoint.generationId, fixture.named.generationId);
  const failed = await run('named-failed', named, namedStart, { failed: true });
  assert.notEqual(passed, failed);
  await managedCut();
  const replace = await operation({ action: 'replace', checkpointId: fixture.named.checkpointId, generationId: fixture.named.generationId });
  assert.notEqual(replace.generationId, fixture.named.generationId);
  assert.equal((await request(namedPath + '/checkpoints')).items.find(item => item.checkpointId === fixture.named.checkpointId)
    ?.generationId, replace.generationId);
  const historyBefore = await spawns();
  assert.equal(historyBefore, 5);
  await historical(passed);
  await historical(failed);
  assert.equal(await spawns(), historyBefore);
  log('history-after-replacement', { runs: [passed, failed], originalGeneration: fixture.named.generationId,
    replacementGeneration: replace.generationId, availability: 'retained', spawnDelta: 0 });
  await run('named-marker-control', named, { kind: 'named', name: markerName }, {
    generation: markerCheckpoint.generationId, marker: { before: true, after: true },
  });
  assert.equal(await spawns(), 6);
  verified = true;
}

try {
  await main();
} finally {
  const results = await Promise.allSettled([
    terminate(activeConsumer, 10_000), terminate(host, appOrigin ? 20_000 : 150_000),
    new Promise(resolve => { site.close(resolve); site.closeAllConnections(); }),
  ]);
  await rm(scratch, { recursive: true, force: true });
  const hostExit = results[1].value;
  let listenerClosed;
  if (appOrigin) {
    listenerClosed = await fetch(appOrigin + '/api/v1/status', { signal: AbortSignal.timeout(2000) })
      .then(() => false, error => error.cause?.code === 'ECONNREFUSED');
  }
  log('cleanup', { hostExit, listenerClosed, privateDirectoryRemoved: true });
  for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, interrupt);
  if (verified) {
    assert.deepEqual(hostExit, { code: 0, signal: null });
    assert.equal(listenerClosed, true);
  }
}

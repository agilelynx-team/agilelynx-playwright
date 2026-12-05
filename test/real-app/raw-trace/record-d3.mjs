// Execute from an independent installation of the package and @playwright/test.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { AppClient } from '@agilelynx/playwright';
import { attempts, chromium, project, redactPlaywrightReport, sha256 as originalSha, snapshotKernel,
  verifyKernelSnapshots, writeEvidence } from './d3-evidence.mjs';
import { createFixtureSite, syntheticAuthorization } from './site.mjs';

const options = parseArgs({ options: Object.fromEntries(
  ['app-bin', 'kernel', 'kernel-identity', 'witness', 'api', 'out', 'app-data-dir', 'app-pid', 'profile', 'account-kind']
    .map(name => [name, { type: 'string' }]),
) }).values;
assert(process.platform === 'darwin' && ['2', '3'].includes(options.api) && options.out, 'Use macOS and --api 2|3 --out DIR');
for (const name of ['app-bin', 'kernel', 'kernel-identity', 'witness']) {
  assert(options[name], `provide --${name}`);
  options[name] = await realpath(options[name]);
}
const api = Number(options.api);
const external = options['app-data-dir'] !== undefined;
const externalPid = Number(options['app-pid']);
if (external) {
  assert(Number.isSafeInteger(externalPid) && externalPid > 1 && options.profile &&
    ['anonymous', 'personal'].includes(options['account-kind']), 'provide --app-pid, --profile and --account-kind for the supplied fixture');
} else {
  assert(!options['app-pid'] && !options.profile && !options['account-kind'], 'external fixture arguments require --app-data-dir');
}
const signedIn = external ? options['account-kind'] === 'personal' : api === 3;
const local = name => fileURLToPath(new URL(name, import.meta.url));
const require = createRequire(import.meta.url);
const version = require('@playwright/test/package.json').version;
assert.equal(require('playwright/package.json').version, version);
assert.equal(require('playwright-core/package.json').version, version);
const cli = require.resolve('@playwright/test/cli');
const packageVersion = JSON.parse(await readFile(new URL('../package.json', import.meta.resolve('@agilelynx/playwright')))).version;
const output = resolve(options.out);
await mkdir(output, { mode: 0o700 });
const scratch = await mkdtemp(join(await realpath(tmpdir()), 'agilelynx-trace-d3-'));
const exec = promisify(execFile);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => ['HOME', 'PATH', 'TMPDIR', 'LANG'].includes(key)));
const stop = new AbortController();
const interrupt = () => stop.abort(new Error('D3 recording interrupted'));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, interrupt);
const site = createFixtureSite();
const unavailableCloud = createServer((_request, response) => response.writeHead(503).end());
let host, runner, appPort, cloudPort, sitePorts = [];
const browserPids = new Set();
const wirePath = join(output, 'wire.jsonl');

function launch(binary, args, childEnv, detached = false) {
  const child = spawn(binary, args, { env: childEnv, stdio: 'ignore', cwd: local('.'), detached });
  const exit = once(child, 'close').then(([code, signal]) => ({ code, signal }), error => ({ error: error.code }));
  return { child, exit, detached };
}

function signal(owned, name) {
  const { child, detached } = owned;
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(detached ? -child.pid : child.pid, name); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}

async function terminate(owned, grace) {
  if (!owned) return;
  signal(owned, 'SIGTERM');
  const timer = setTimeout(() => signal(owned, 'SIGKILL'), grace);
  try { return await owned.exit; } finally { clearTimeout(timer); }
}

async function until(read, ms, message, abort = stop.signal) {
  const deadline = performance.now() + ms;
  do {
    const value = await read();
    if (value) return value;
    await delay(60, undefined, { signal: abort });
  } while (performance.now() < deadline);
  assert.fail(message);
}

async function refused(port) {
  const socket = connect(port, '127.0.0.1');
  socket.setTimeout(400, () => socket.destroy(new Error('listener shutdown probe timed out')));
  try {
    await once(socket, 'connect');
    return false;
  } catch (error) {
    if (error.code === 'ECONNREFUSED') return true;
    throw error;
  } finally { socket.destroy(); }
}

async function witnessExternal(port) {
  const { stdout: identity } = await exec(options.witness, ['--host', String(externalPid), options['app-bin']], { env, timeout: 3000 });
  assert.match(identity.trim(), /^\d+\.\d{6}$/);
  if (port) {
    const { stdout: listener } = await exec('lsof', ['-nP', '-a', '-p', String(externalPid), `-i4TCP@127.0.0.1:${port}`, '-sTCP:LISTEN', '-Fpn'],
      { env, timeout: 3000 });
    const fields = listener.trim().split('\n');
    assert.deepEqual(fields.filter(field => field.startsWith('p')), [`p${externalPid}`]);
    assert(fields.includes(`n127.0.0.1:${port}`), 'supplied App PID did not own the exact discovery listener');
  }
  return identity.trim();
}

function allTests(suite) {
  return [...(suite.specs ?? []).flatMap(spec => spec.tests.map(test => ({ title: spec.title, id: spec.id, ...test }))),
    ...(suite.suites ?? []).flatMap(allTests)];
}

const dimensions = ({ testId, project, retry, parallelIndex, workerIndex, status, expectedStatus }) =>
  ({ testId, project, retry, parallelIndex, workerIndex, status, expectedStatus });
function one(rows, event) {
  const found = rows.filter(row => row.event === event);
  assert.equal(found.length, 1, `expected exactly one ${event}`);
  return found[0];
}

async function observeReport(results, rows, db, profile, scope, origins) {
  const created = one(rows, 'run');
  assert.equal(created.http, 201);
  assert.match(created.run, /^[0-9a-f-]{36}$/);
  const probe = one(rows, 'probe');
  assert(probe.method === 'GET' && probe.http === 200 && probe.version === 'raw-trace-source-v1' && probe.noStore);
  const finish = one(rows.filter(row => row.event !== 'patch' || row.status), 'patch');
  assert(finish.run === created.run && finish.http === 204 && finish.status === 'failed');
  const statements = rows.filter(row => row.event === 'register');
  const posts = rows.filter(row => row.event === 'signals');
  assert.equal(statements.length, 2);
  assert(posts.length > 0 && posts.every(post => post.run === created.run && post.http === 204));
  const signals = posts.flatMap(({ signals }) => signals);
  assert.equal(signals.length, 3);
  assert.deepEqual(signals.map(({ seq }) => seq).sort((a, b) => a - b), [0, 1, 2]);

  const { stdout } = await exec('python3', ['-B', local('inspect-d3-db.py'), db, created.run], { timeout: 10_000 });
  const stored = JSON.parse(stdout);
  assert.deepEqual(stored.runs.map(run => ({ ...run, totals: JSON.parse(run.totals) })), [{ id: created.run, status: 'failed',
    workers: 1, playwrightVersion: version, packageVersion, totals: { passed: 1, failed: 2, flaky: 0, skipped: 0 } }]);
  assert.deepEqual(stored.projects, [{ project, major: 152, build: 0, chromium, mode: 'agilelynx' }]);
  assert.equal(stored.signals.length, 3);
  assert.equal(stored.sources.length, 2);
  assert.deepEqual(stored.writer, [{ signedIn: signedIn ? 1 : 0, workspace: scope?.workspaceId ?? null,
    context: scope?.contextId ?? null, bootBound: 1 }]);
  assert.equal(stored.hosted, 0);
  assert(Object.values(stored.m3).every(count => count === 0));

  const seenSeq = new Set();
  const savedArchives = [];
  const normalized = [];
  for (const { id, title, expectedStatus, results: [result] } of results) {
    const { status, workerIndex, parallelIndex, retry } = result;
    const original = { testId: id, project, retry, parallelIndex, workerIndex, status, expectedStatus };
    assert.equal(status, attempts.get(title), `unexpected result for ${title}`);
    assert.equal(expectedStatus, 'passed');
    assert.equal(retry, 0);
    assert.equal(parallelIndex, 0);
    assert.equal(result.annotations.find(item => item.type === 'chromium')?.description, chromium);
    const reported = signals.find(signal => signal.testId === id);
    assert(reported && !seenSeq.has(reported.seq), 'ordinary signal missing or reused');
    seenSeq.add(reported.seq);
    const actual = stored.signals.find(signal => signal.seq === reported.seq);
    assert(actual && actual.profile === profile.name);
    assert.deepEqual(dimensions(actual), status === 'passed' ? { ...original, workerIndex: null } : original);
    assert.deepEqual(dimensions(reported), status === 'passed' ? { ...original, workerIndex: undefined } : original);
    const native = result.attachments.filter(({ name }) => name === 'trace');
    const storedTrace = actual.attachments.filter(({ name }) => name === 'trace');
    if (status === 'passed') {
      assert.equal(native.length + storedTrace.length, 0);
      assert(!statements.some(item => item.seq === reported.seq) && !stored.sources.some(item => item.seq === reported.seq));
      normalized.push({ title, seq: reported.seq, ...original });
      continue;
    }
    assert.equal(native.length, 1);
    assert.equal(storedTrace.length, 1);
    assert.equal(native[0].contentType, 'application/zip');
    const archive = await realpath(native[0].path);
    const inside = relative(join(scratch, 'results'), archive);
    assert(inside && !isAbsolute(inside) && !inside.startsWith('..' + sep), 'native attachment outside the run output');
    assert.equal(await realpath(storedTrace[0].path), archive);
    const first = statements.find(item => item.seq === reported.seq);
    const post = posts.find(item => item.signals.some(signal => signal.seq === reported.seq));
    assert(first?.run === created.run && first.http === 201 && first.replySeq === reported.seq && first.noStore && !first.query);
    assert(post.finished <= first.started, 'registration preceded confirmed signal');
    const bytes = await readFile(archive);
    const declaration = { ...original, producer: 'playwright-test-native', playwrightVersion: version,
      bytes: bytes.length, sha256: originalSha(bytes) };
    assert.deepEqual(first.declaration, declaration);
    assert.deepEqual(first.keys, Object.keys(declaration).sort());
    const sealed = stored.sources.find(item => item.seq === reported.seq);
    assert.deepEqual(sealed, { seq: reported.seq, ...original, revoked: 0, sealed: 1 });
    const saved = `${status}.zip`;
    await copyFile(archive, join(output, saved), constants.COPYFILE_EXCL);
    assert.equal(originalSha(await readFile(join(output, saved))), declaration.sha256);
    const inspection = await exec('python3', ['-B', local('inspect.py'), archive, local('.'), version, status,
      origins.origin, origins.assetOrigin], { timeout: 10_000,
      env: { ...env, RAW_TRACE_FIXTURE_AUTHORIZATION: syntheticAuthorization, RAW_TRACE_REAL_APP: '1' } });
    const checked = JSON.parse(inspection.stdout);
    assert.equal(checked.sha256, declaration.sha256);
    savedArchives.push({ name: saved, ...checked });
    normalized.push({ title, seq: reported.seq, ...declaration });
  }
  assert.equal(new Set(savedArchives.map(({ sha256 }) => sha256)).size, 2, 'reused original Trace');
  return { run: created.run, report: normalized, archives: savedArchives, hosted: stored.hosted, m3: stored.m3 };
}

let evidence;
let failure;
let externalIdentity;
try {
  const appSha256 = originalSha(await readFile(options['app-bin']));
  const identityTool = options['kernel-identity'];
  const identityToolSha256 = originalSha(await readFile(identityTool));
  const kernelSnapshot = { kernel: options.kernel, identityTool, env, scratch, output };
  const before = await snapshotKernel({ ...kernelSnapshot, phase: 'before' });
  let data;
  if (external) {
    data = await realpath(options['app-data-dir']);
    assert(basename(data) === 'data' && basename(dirname(data)) === 'desktop', 'expected an isolated App fixture discovery directory');
    const fixtureRoot = await stat(dirname(dirname(data)));
    assert(fixtureRoot.isDirectory() && fixtureRoot.uid === process.getuid() && (fixtureRoot.mode & 0o077) === 0,
      'expected a private fixture root owned by this user');
    externalIdentity = await witnessExternal();
  } else {
    const app = join(scratch, 'agilelynx-headless');
    await copyFile(options['app-bin'], app);
    await chmod(app, 0o700);
    assert.equal(originalSha(await readFile(app)), appSha256);
    const root = join(scratch, 'host');
    await mkdir(root, { mode: 0o700 });
    let args = ['serve-checkpoint-fixture', '--root', root, '--kernel', options.kernel];
    let hostEnv = env;
    if (api === 2) {
      unavailableCloud.listen(0, '127.0.0.1');
      await once(unavailableCloud, 'listening');
      cloudPort = unavailableCloud.address().port;
      args = ['serve-fixture', '--kernel', options.kernel, '--profile', 'D3 Recording'];
      hostEnv = { ...env, AGILELYNX_TEAM_LOCAL: '1', AGILELYNX_TEAM_FIXTURE_ROOT: root,
        AGILELYNX_API_BASE: `http://127.0.0.1:${cloudPort}` };
    }
    host = launch(app, args, hostEnv);
    data = join(root, 'desktop', 'data');
  }
  const client = await until(async () => {
    if (host) assert(host.child.exitCode === null && host.child.signalCode === null, 'owned App exited before discovery');
    return AppClient.connect(data, { timeoutMs: 500 }).catch(() => undefined);
  }, 150_000, `API${api} real App did not publish discovery`);
  appPort = Number((await readFile(join(data, 'api_port'), 'utf8')).trim());
  assert(Number.isInteger(appPort) && appPort > 0 && appPort <= 65535);
  if (external) assert.equal(await witnessExternal(appPort), externalIdentity);
  assert.equal(client.apiVersion, api);
  await assert.rejects(access(join(data, 'failure_capture_grant')), { code: 'ENOENT' });
  const scope = await client.workspace();
  assert.equal(Boolean(scope && !scope.groupId), api === 3);
  const profiles = await (scope ?? client).profiles();
  const profileName = external ? options.profile : (scope ? 'A5 no-cut Profile' : 'D3 Recording');
  const profile = profiles.find(({ name }) => name === profileName);
  assert(profile && profile.kernelMajor === 152 && !profile.running);
  const origins = await site.start();
  sitePorts = Object.values(origins).map(origin => Number(new URL(origin).port));
  const spec = join(scratch, 'run.env.json');
  await writeFile(spec, JSON.stringify({ version: 1, name: `D3 API${api}`, kernelMajor: 152, profiles: [profile.name] }), { mode: 0o600 });
  const reportFile = join(scratch, 'report.json');
  const timingFile = join(scratch, 'timing.json');
  runner = launch(process.execPath, [cli, 'test', '-c', local('playwright.d3.config.mjs')], {
    ...env, RAW_TRACE_REAL_APP: '1', RAW_TRACE_SITE: origins.origin, D3_RESULTS: join(scratch, 'results'),
    PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile, AGILELYNX_APP_DATA_DIR: data, AGILELYNX_ENV: spec,
    AGILELYNX_J1_TIMING: timingFile, D3_WIRE: wirePath, D3_APP_ORIGIN: `http://127.0.0.1:${appPort}`,
    D3_KERNEL: options.kernel, D3_WITNESS: options.witness, D3_APP_PID: String(external ? externalPid : host.child.pid),
    NODE_OPTIONS: `--import=${new URL('observe-d3.mjs', import.meta.url).href}`,
    ...(scope ? { D3_WORKSPACE: scope.workspaceId, D3_CONTEXT: scope.contextId } : {}),
  }, true);
  const exit = await Promise.race([runner.exit, delay(65_000, null, { signal: stop.signal, ref: false })]);
  assert.deepEqual(exit, { code: 1, signal: null }, 'real native runner did not preserve failure exit 1');
  const nativeReport = await readFile(reportFile);
  const report = JSON.parse(nativeReport);
  const results = report.suites.flatMap(allTests);
  assert.equal(results.length, 3);
  assert.deepEqual(results.map(test => test.title).sort(), [...attempts.keys()].sort());
  assert.equal(new Set(results.map(test => test.id)).size, 3);
  assert(results.every(test => test.projectName === project && test.results.length === 1));
  const rows = (await readFile(wirePath, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert(rows.filter(row => row.event === 'status').some(row => row.api === api && row.http === 200 && !row.team));
  assert(!rows.some(row => row.event === 'capture-route' || row.capture));
  assert(rows.filter(row => ['run', 'probe', 'signals', 'register', 'patch', 'start', 'stop'].includes(row.event))
    .every(row => row.scoped === (api === 3) && row.currentContext));
  const starts = rows.filter(row => row.event === 'start');
  assert.equal(starts.length, 3);
  assert(starts.every(row => row.http === 200 && row.cdpReady && row.build === 0 && row.chromium === chromium && row.cdpPort));
  const stops = rows.filter(row => row.event === 'stop');
  assert(stops.length === 3 && stops.every(row => (scope ? [200, 202] : [204]).includes(row.http)));
  const browsers = rows.filter(row => row.event === 'browser');
  assert.equal(browsers.length, 3);
  for (const { pid, testId, workerIndex } of browsers) {
    const matched = results.find(test => test.id === testId);
    assert(matched?.results[0].workerIndex === workerIndex && Number.isInteger(pid) && pid > 1);
    assert.equal(starts.filter(row => row.workerIndex === workerIndex).length, 1);
    assert.equal(stops.filter(row => row.workerIndex === workerIndex).length, 1);
    browserPids.add(pid);
  }
  assert.equal(browserPids.size, 3);
  const cdpPorts = new Set(starts.map(row => row.cdpPort));
  assert.equal(cdpPorts.size, 3);
  for (const port of cdpPorts) await until(() => refused(port), 5000, 'owned browser CDP still open');
  for (const pid of browserPids) await until(() => {
    try { process.kill(pid, 0); return false; } catch (error) { if (error.code === 'ESRCH') return true; throw error; }
  }, 5000, 'witnessed owned browser still present');
  assert.equal((await (scope ?? client).profiles()).find(item => item.id === profile.id)?.running, false);
  assert.deepEqual([report.stats.expected, report.stats.unexpected, report.stats.flaky, report.stats.skipped], [1, 2, 0, 0],
    JSON.stringify(results.map(({ title, results: [result] }) => ({ title, status: result.status }))));
  assert.deepEqual(site.requests, { page: 3, authorizedDetails: 3, crossAsset: 3, rejected: 0 });
  const { reporterEndMs } = JSON.parse(await readFile(timingFile, 'utf8'));
  assert(Number.isFinite(reporterEndMs) && reporterEndMs >= 0 && reporterEndMs <= 5000);
  const stored = await observeReport(results, rows, join(data, 'agilelynx.db'), profile, scope, origins);
  assert(starts.every(row => row.run === (scope ? stored.run : undefined)));
  if (external) assert.equal(await witnessExternal(appPort), externalIdentity, 'report host changed during the consumer run');
  const after = await snapshotKernel({ ...kernelSnapshot, phase: 'after' });
  verifyKernelSnapshots(before, after);
  assert.equal(originalSha(await readFile(options['app-bin'])), appSha256);
  assert.equal(originalSha(await readFile(identityTool)), identityToolSha256);
  const playwrightReport = await writeEvidence(output, 'playwright.json', redactPlaywrightReport(report));
  evidence = { api, exit: exit.code, appSha256, kernelSha256: before.executable.sha256,
    kernelBundle: { identityToolSha256, identity: before.identity, entries: before.entries, before: before.file, after: after.file },
    playwrightReport: { ...playwrightReport, nativeSha256: originalSha(nativeReport) }, playwrightVersion: version, packageVersion, chromium,
    reporterEndMs, started: starts.length, stopped: stops.length, ownedBrowsersGone: browserPids.size,
    cdpListenersClosed: cdpPorts.size, requests: site.requests, ...stored };
} catch (error) {
  failure = error;
} finally {
  await terminate(runner, 5000);
  const hostExit = await terminate(host, 30_000);
  await site.close();
  if (cloudPort) await new Promise(done => {
    unavailableCloud.close(done);
    unavailableCloud.closeAllConnections();
  });
  const ports = [external ? undefined : appPort, cloudPort, ...sitePorts].filter(Boolean);
  const listenersClosed = (await Promise.all(ports.map(refused))).every(Boolean);
  await rm(scratch, { recursive: true, force: true });
  await assert.rejects(access(scratch), { code: 'ENOENT' });
  const cleanup = { ...(external ? { externalHost: 'caller-owned', externalHostVerified: Boolean(evidence) } : { hostExit }),
    listenersClosed, checkedListeners: ports.length, scratchRemoved: true };
  await writeFile(join(output, 'cleanup.json'), JSON.stringify(cleanup, null, 2) + '\n', { mode: 0o600 });
  if (failure) throw failure;
  if (!external) assert.deepEqual(hostExit, { code: 0, signal: null });
  assert(listenersClosed);
  await writeFile(join(output, 'evidence.json'), JSON.stringify({ ...evidence, cleanup }, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ api, exit: evidence.exit, reporterEndMs: evidence.reporterEndMs, archives: evidence.archives,
    ownedBrowsersGone: evidence.ownedBrowsersGone, cleanup }));
}

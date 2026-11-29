import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { AppClient } from '@agilelynx/playwright';
import { caseAttachment, sentinel, uuid, verifyLiveProcesses, verifyReport } from './evidence.mjs';

// The driver can be copied into an independently installed tarball consumer.
const packageEntry = import.meta.resolve('@agilelynx/playwright');
const { readDiscovery } = await import(new URL('discovery.js', packageEntry));
const { openWorkerSession } = await import(new URL('session.js', packageEntry));
const packageCli = fileURLToPath(new URL('cli.js', packageEntry));

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const cli = require.resolve('@playwright/test/cli');
const config = fileURLToPath(new URL('./acceptance.config.ts', import.meta.url));

function argumentsFor(args) {
  const { values } = parseArgs({ args, options: {
    'app-data-dir': { type: 'string' }, kernel: { type: 'string' }, major: { type: 'string' },
    build: { type: 'string' }, chromium: { type: 'string' }, mode: { type: 'string' },
    profile: { type: 'string', multiple: true }, workspace: { type: 'string' }, group: { type: 'string' },
    'output-root': { type: 'string' }, 'expect-code': { type: 'string' }, probe: { type: 'boolean' },
    'cli-baseline': { type: 'boolean' },
    'host-pid': { type: 'string' }, 'process-witness': { type: 'string' },
    'fault-control-dir': { type: 'string' }, 'fault-operation': { type: 'string' },
  }});
  const mode = values.mode ?? 'api2';
  const major = Number(values.major);
  const build = Number(values.build);
  const profiles = values.profile ?? [];
  assert(['api2', 'personal-api3', 'team'].includes(mode), 'mode must be api2, personal-api3 or team');
  assert(values['app-data-dir'] && values.kernel && values.chromium, 'supply discovery directory, brand kernel path and Chromium version');
  assert(Number.isSafeInteger(major) && major > 0 && values.build && Number.isSafeInteger(build) && build >= 0,
    'supply expected kernel major and build');
  assert(profiles.length === 2 && new Set(profiles).size === 2, 'supply two distinct dedicated --profile values');
  if (mode === 'team') {
    assert([values.workspace, values.group, ...profiles].every((id) => typeof id === 'string' && uuid.test(id)),
      'team selection requires workspace, group and two Profile UUIDs');
  }
  if (values['fault-control-dir'] || values['fault-operation']) {
    assert(values['expect-code'] && values['fault-control-dir'], 'a controlled fault requires a directory and expected code');
    assert(['list', 'start'].includes(values['fault-operation'] ?? 'list'), 'fault operation must be list or start');
  }
  const hostPid = Number(values['host-pid']);
  if (!values.probe && !values['expect-code']) {
    assert(Number.isSafeInteger(hostPid) && hostPid > 0 && values['process-witness'],
      'real browser acceptance requires an owned isolated --host-pid and --process-witness');
  }
  return { ...values, mode, major, build, profiles, hostPid, dir: resolve(values['app-data-dir']) };
}

function envSpec(input, name, baseUrl) {
  const common = { name, kernelMajor: input.major, baseUrl };
  if (input.mode !== 'team') return { version: 1, ...common, profiles: input.profiles };
  return { version: 2, ...common, workspaceId: input.workspace, groupId: input.group,
    profiles: input.profiles.map((id) => ({ id })) };
}

async function preflight(input) {
  const discovery = await readDiscovery(input.dir);
  const client = await AppClient.connect(input.dir);
  const status = await client.status();
  const team = status.capabilities?.includes('team-workspaces-v1') === true;
  console.log(JSON.stringify({ check: 'handshake', apiVersion: status.apiVersion, appVersion: status.version, team,
    port: discovery.port, platform: process.platform, arch: process.arch }));
  const wanted = input.mode === 'api2' ? 2 : 3;
  assert.equal(status.apiVersion, wanted, `GET /api/v1/status did not advertise API${wanted}`);
  if (input.mode === 'team') assert(team, 'GET /api/v1/status is missing team-workspaces-v1');
  const executable = await realpath(input.kernel);
  const sha256 = await fileDigest(executable);
  const { stdout } = await exec(executable, ['--polychrome-probe'], { timeout: 15_000 });
  assert.equal(await fileDigest(executable), sha256, 'kernel file changed during the brand probe');
  const facts = new Set(stdout.trim().split(/\s+/));
  for (const expected of ['brand=agilelynx', `chrome-major=${input.major}`, `kernel-build=${input.build}`]) {
    assert(facts.has(expected), `physical kernel probe is missing ${expected}`);
  }
  const kernel = (await client.kernels()).find((row) => row.major === input.major && row.build === input.build);
  assert(kernel?.chromiumVersion === input.chromium, 'GET /api/v1/kernels does not contain the expected exact build');
  console.log(JSON.stringify({ check: 'brand-kernel', major: kernel.major, build: kernel.build,
    chromium: kernel.chromiumVersion, source: kernel.source, sha256 }));
  return { client, discovery, kernelProbe: { executable, sha256 } };
}

async function fileDigest(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function selectedProfiles(input, client) {
  const path = input.mode === 'api2' ? '/api/v1/profiles'
    : input.mode === 'team' ? '/api/v1/workspaces/{workspaceId}/groups/{groupId}/profiles'
    : '/api/v1/workspaces/{workspaceId}/profiles';
  let available;
  try {
    available = await client.profiles();
  } catch (error) {
    throw new Error(`GET ${path} failed: ${error.code ?? 'transport'}: ${error.message}`, { cause: error });
  }
  return input.profiles.map((reference, slot) => {
    const profile = available.find((item) => (input.mode === 'team' ? item.id : item.name) === reference);
    assert(profile?.kernelMajor === input.major && !profile.running,
      `GET ${path}: worker slot ${slot} requires a dedicated, idle Profile of M${input.major}`);
    return profile;
  });
}

async function probeProfiles(input, client) {
  let scope;
  try {
    scope = await client.workspace(envSpec(input, 'j1-probe', undefined));
  } catch (error) {
    throw new Error(`GET /api/v1/context failed: ${error.code ?? 'transport'}: ${error.message}`, { cause: error });
  }
  const profiles = await selectedProfiles(input, scope ?? client);
  console.log(JSON.stringify({ check: 'profile-readiness', mode: input.mode, expectedMajor: input.major,
    idleProfiles: profiles.length, existingBaselines: profiles.filter((profile) => profile.hasBaseline).length }));
}

async function witnessWorkers(input, root, phase, kernelProbe, childHasExited) {
  const peers = await eventually(() => {
    assert(!childHasExited(), `${phase}: Playwright exited before both live browsers could be sampled`);
    return Promise.all([0, 1].map(async (slot) => {
      try {
        return JSON.parse(await readFile(join(root, `${phase}-live-${slot}.json`), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    }));
  }, (rows) => rows.every(Boolean), 'two CDP browsers did not reach the live rendezvous', 45_000);
  assert(peers.every(({ pid }) => Number.isSafeInteger(pid) && pid > 0), 'invalid CDP process identity');
  const pids = peers.map(({ pid }) => pid);
  const { stdout } = await exec(resolve(input['process-witness']), [input.hostPid, ...pids].map(String), {
    timeout: 3_000, maxBuffer: 32_768,
  }).catch(({ code }) => { throw new Error(`isolated process witness failed (${code})`); });
  const [pidA, executableA, pidB, executableB, end, ...rest] = stdout.split('\0');
  assert(end === '' && rest.length === 0, 'malformed isolated process sample');
  verifyLiveProcesses(peers, { processes: [
    { pid: Number(pidA), executable: executableA }, { pid: Number(pidB), executable: executableB },
  ] }, kernelProbe.executable);
  assert.equal(await fileDigest(kernelProbe.executable), kernelProbe.sha256, 'active kernel file differs from the probed digest');
  await writeFile(join(root, `${phase}-live-verified`), '', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ check: 'physical-browser-overlap', phase, pids, sha256: kernelProbe.sha256 }));
}

async function runChild(input, root, spec, phase, profiles, kernelProbe) {
  const envFile = join(root, `${phase}.env.json`);
  const reportFile = join(root, `${phase}.report.json`);
  const timing = join(root, `${phase}.timing.json`);
  await writeFile(envFile, JSON.stringify(spec), { mode: 0o600 });
  const env = {
    ...process.env, AGILELYNX_APP_DATA_DIR: input.dir, AGILELYNX_ENV: envFile, FORCE_COLOR: '0',
    PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile, AGILELYNX_J1_TIMING: timing, AGILELYNX_J1_PHASE: phase,
    AGILELYNX_J1_ORIGIN: spec.baseUrl, AGILELYNX_J1_MODE: input.mode, AGILELYNX_J1_CASE_RUN: spec.name,
    AGILELYNX_J1_CHROMIUM: input.chromium, AGILELYNX_J1_BUILD: String(input.build),
    AGILELYNX_J1_PROFILES: JSON.stringify(profiles.map(({ id, name }) => ({ id, name }))),
    AGILELYNX_J1_STATE_DIR: root,
  };
  delete env.NO_COLOR;
  const stop = new AbortController();
  let childExited = false;
  const child = exec(process.execPath, [cli, 'test', '-c', config, '--output', join(root, phase)], {
    env, timeout: 360_000, maxBuffer: 2_000_000, signal: stop.signal,
  }).then(() => 0, (error) => error.code).finally(() => { childExited = true; });
  try {
    await witnessWorkers(input, root, phase, kernelProbe, () => childExited);
  } catch (error) {
    stop.abort();
    await child;
    throw error;
  }
  const exit = await child;
  assert.equal(exit, phase === 'failure' ? 1 : 0, `${phase} Playwright exit code`);
  const report = JSON.parse(await readFile(reportFile, 'utf8'));
  const results = [];
  const visit = (suite) => {
    for (const nested of suite.suites ?? []) visit(nested);
    for (const item of suite.specs ?? []) for (const test of item.tests ?? []) {
      assert.equal(test.results.length, 1, 'each synthetic test must run exactly once');
      const [result] = test.results;
      results.push({ ...result, testId: item.id, title: item.title, project: test.projectName,
        expectedStatus: test.expectedStatus });
    }
  };
  report.suites.forEach(visit);
  const count = phase === 'seed' ? 1 : 2;
  assert.equal(results.length, 2 * count, `${phase}: total Playwright results`);
  assert.equal(new Set(results.map(({ testId }) => testId)).size, results.length, 'duplicate Playwright test IDs');
  const cases = [];
  const tracks = new Set();
  for (const slot of [0, 1]) {
    const slotResults = results.filter((row) => row.parallelIndex === slot);
    assert.equal(slotResults.length, count, `${phase}: missing tests for worker slot ${slot}`);
    assert.equal(new Set(slotResults.map((row) => row.workerIndex)).size, 1, `${phase}: worker slot restarted unexpectedly`);
    let track;
    for (const iteration of phase === 'seed' ? [] : [1, 2]) {
      const worker = JSON.parse(await readFile(join(root, `${phase}-case-${slot}-${iteration}.json`), 'utf8'));
      assert.equal(worker.label, spec.name, 'stale worker evidence');
      assert.equal(worker.slot, slot, 'worker evidence slot');
      assert.equal(worker.iteration, iteration, 'worker evidence iteration');
      assert.equal(worker.profileId, profiles[slot].id, 'worker start returned another Profile');
      assert.equal(worker.profileName, profiles[slot].name, 'worker resolved another Profile name');
      assert([1, 2].includes(worker.track), 'unexpected test track');
      track ??= worker.track;
      assert.equal(worker.track, track, 'slot changed test track within a run');
      tracks.add(track);
      const row = slotResults.find(({ testId }) => testId === worker.testId);
      assert(row, 'worker test ID did not appear in Playwright JSON for that slot');
      assert.equal(row.title, `${spec.name} track ${worker.track} iteration ${iteration}`);
      assert.equal(row.workerIndex, worker.workerIndex);
      assert.equal(row.expectedStatus, 'passed');
      assert.equal(row.retry, 0);
      const failed = phase === 'failure' && slot === 0 && iteration === 2;
      assert.equal(worker.status, failed ? 'failed' : 'passed', 'worker scenario status');
      assert.equal(row.status, worker.status, 'Playwright outcome for individual case');
      if (failed) assert(row.errors?.some(({ message }) => message?.includes(sentinel)), 'missing intentional failure');
      const attachments = row.attachments.filter(({ name, path }) => name !== 'agilelynx-meta' && path);
      const synthetic = attachments.filter(({ name }) => name.startsWith('acceptance-'));
      assert.equal(synthetic.length, 1, 'one synthetic attachment per exercise case');
      const [attachment] = synthetic;
      assert.equal(worker.attachment, `acceptance-${spec.name}-s${slot}-i${iteration}`);
      assert.equal(attachment.name, worker.attachment);
      assert.equal(attachment.contentType, 'text/plain');
      assert.equal(await readFile(attachment.path, 'utf8'), caseAttachment(worker.attachment), 'Playwright attachment bytes');
      const additionalAttachments = await Promise.all(attachments.filter((item) => item !== attachment).map(async (item) => ({
        ...item, sha256: await fileDigest(item.path),
      })));
      if (input.mode === 'team') {
        assert(uuid.test(worker.runId) && uuid.test(worker.profileUsageId), 'missing actual team start usage or run binding');
      }
      cases.push({ ...row, attachment, additionalAttachments, profileId: worker.profileId, profileName: profiles[slot].name,
        runId: worker.runId, profileUsageId: worker.profileUsageId });
    }
  }
  assert.equal(results.filter((row) => row.status === 'passed').length, 2 * count - (phase === 'failure' ? 1 : 0));
  if (phase !== 'seed') {
    assert.equal(tracks.size, 2, 'each slot must run one distinct serial track');
    assert.equal(new Set(cases.map(({ testId }) => testId)).size, 4);
    assert.equal(new Set(cases.map(({ attachment }) => attachment.path)).size, 4, 'reused Playwright attachment');
    if (input.mode === 'team') {
      assert.equal(new Set(cases.map(({ runId }) => runId)).size, 1, 'team workers observed different writer runs');
      for (const slot of [0, 1]) {
        assert.equal(new Set(cases.filter((row) => row.parallelIndex === slot).map((row) => row.profileUsageId)).size,
          1, 'a slot started multiple Profile usages');
      }
    }
  }
  const { reporterEndMs } = phase === 'seed' ? { reporterEndMs: null } : JSON.parse(await readFile(timing, 'utf8'));
  if (phase !== 'seed') assert(Number.isFinite(reporterEndMs) && reporterEndMs <= 5_000, 'reporter exceeded five seconds');
  console.log(JSON.stringify({ check: 'browser-workers', phase, workers: 2, exit, reporterEndMs }));
  return { status: exit === 0 ? 'passed' : 'failed', cases, runId: cases[0]?.runId };
}

// The current personal REST contract can write reports. Read the dedicated app's persisted rows in read-only mode.
const readPersonal = `
import json, sqlite3, sys
from pathlib import Path
db = Path(sys.argv[1]).resolve()
with sqlite3.connect(db.as_uri() + '?mode=ro', uri=True) as c:
    c.row_factory = sqlite3.Row
    rows = c.execute("""SELECT r.id, r.workers, r.status, r.totals, p.kernel_major, p.kernel_build, p.chromium_version, p.mode
        FROM run_projects p JOIN runs r ON r.id=p.run_id
        WHERE json_extract(p.env_spec_snapshot, '$.name')=?""", (sys.argv[2],)).fetchall()
    result = [{**dict(r), "signals": [dict(s) for s in c.execute(
        """SELECT seq, test_id AS testId, title_path AS titlePath, project, status,
           expected_status AS expectedStatus, retry, parallel_index AS parallelIndex,
           profile_name AS profileName, attachments
           FROM run_signals WHERE run_id=? ORDER BY seq""", (r["id"],))]}
        for r in rows]
print(json.dumps(result))
`;

async function checkPersonalReport(input, name, expected) {
  const { stdout } = await exec(process.platform === 'win32' ? 'python' : 'python3',
    ['-c', readPersonal, join(input.dir, 'agilelynx.db'), name], { timeout: 10_000 });
  const rows = JSON.parse(stdout);
  assert.equal(rows.length, 1, 'one actual persisted report per unique scenario');
  const row = rows[0];
  assert.equal(row.kernel_major, input.major);
  assert.equal(row.kernel_build, input.build);
  assert.equal(row.chromium_version, input.chromium);
  assert.equal(row.mode, 'agilelynx');
  await verifyReport(expected, {
    ...row, totals: JSON.parse(row.totals), signals: row.signals.map((signal) => ({
      ...signal, titlePath: JSON.parse(signal.titlePath), attachments: JSON.parse(signal.attachments),
    })),
  }, ({ path }) => readFile(path));
  console.log(JSON.stringify({ check: 'app-persisted-report', status: row.status, exactSignals: row.signals.length,
    syntheticAttachments: row.signals.length,
    totalAttachments: row.signals.reduce((count, signal) => count + JSON.parse(signal.attachments).length, 0) }));
}

async function eventually(read, accept, message, timeout = 15_000) {
  const deadline = performance.now() + timeout;
  do {
    const value = await read();
    if (accept(value)) return value;
    await delay(120);
  } while (performance.now() < deadline);
  throw new Error(message);
}

async function checkTeamReport(discovery, scope, input, name, expected) {
  const prefix = `/workspaces/${input.workspace}/groups/${input.group}/runs`;
  const get = async (path, binary = false) => {
    const response = await fetch(`http://127.0.0.1:${discovery.port}/api/v1${path}`, {
      headers: { authorization: `Bearer ${discovery.token}`, 'x-agilelynx-context': scope.contextId },
      redirect: 'error', signal: AbortSignal.timeout(3_000),
    });
    assert(response.ok, `GET team report endpoint returned HTTP ${response.status}`);
    return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
  };
  const run = await eventually(async () => {
    const page = await get(`${prefix}?limit=100`);
    const matches = page.items.filter((item) => item.projects?.some((project) => project.envSpec?.name === name));
    assert(matches.length <= 1, 'duplicate persisted team reports for one scenario');
    return matches[0];
  }, (value) => value?.status === expected.status, 'actual team report was not visible with the expected outcome');
  assert.equal(run.id, expected.runId, 'team list returned another writer run');
  const detail = await get(`${prefix}/${run.id}`);
  assert.equal(detail.workspaceId, input.workspace, 'persisted team report workspace');
  assert.equal(detail.groupId, input.group, 'persisted team report group');
  assert.equal(detail.projects.length, 1, 'one team project for the scenario');
  assert.equal(detail.projects[0].envSpec.name, name, 'persisted team scenario identity');
  const { items } = await eventually(() => get(`${prefix}/${run.id}/signals?limit=50`),
    ({ items }) => items.length >= expected.cases.length && items.every((row) => row.attachments?.length &&
      row.attachments.every((a) => a.syncState === 'ready')), 'four ready synced test attachments were not visible');
  await verifyReport(expected, { ...detail, signals: items },
    ({ attachmentId }) => get(`${prefix}/${run.id}/attachments/${attachmentId}`, true));
  console.log(JSON.stringify({ check: 'app-team-report', status: detail.status, exactSignals: items.length,
    actualUsages: detail.profileUsages.length, downloaded: items.reduce((count, signal) => count + signal.attachments.length, 0) }));
}

// The isolated producer owns disconnect/revoke/switch actions. Hold the consumer's original scope
// across the action without passing credentials or controlling the host network.
async function checkControlledFault(input, spec, client) {
  const scope = await client.workspace(spec);
  const operation = input['fault-operation'] ?? 'list';
  const active = scope ?? client;
  let profile;
  if (operation === 'start') {
    profile = (await active.profiles()).find((row) =>
      (input.mode === 'team' ? row.id : row.name) === input.profiles[0]);
    assert(profile?.kernelMajor === input.major && !profile.running, 'need a dedicated idle Profile before the fault');
  }
  const root = resolve(input['fault-control-dir']);
  const marker = join(root, 'ready.json');
  const nonce = randomUUID();
  await writeFile(marker, JSON.stringify({ nonce, operation }), { mode: 0o600, flag: 'wx' });
  try {
    await eventually(() => readFile(join(root, 'applied'), 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    }), (value) => value.trim() === nonce, 'isolated producer did not confirm the fault');
    await assert.rejects(async () => {
      if (operation === 'list') await active.profiles();
      else if (scope) {
        const claim = await scope.start(profile.id, { headless: true });
        await scope.stop(profile.id, claim).catch(() => {});
      } else {
        await client.start(profile.id, { headless: true });
        await client.stop(profile.id).catch(() => {});
      }
    }, { code: input['expect-code'] });
    console.log(JSON.stringify({ check: 'actual-app-denial', operation, code: input['expect-code'] }));
  } finally {
    await rm(marker, { force: true });
  }
}

async function main() {
  const input = argumentsFor(process.argv.slice(2));
  const { client, discovery, kernelProbe } = await preflight(input);
  if (input.probe) return probeProfiles(input, client);
  if (input['fault-control-dir']) {
    await checkControlledFault(input, envSpec(input, 'j1-controlled-fault', undefined), client);
    return;
  }
  const output = await realpath(input['output-root'] ? resolve(input['output-root']) : tmpdir());
  const root = await mkdtemp(join(output, 'agilelynx-j1-'));
  const site = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('<!doctype html><title>Agilelynx synthetic J1</title><p>Synthetic test site</p>');
  });
  try {
    await new Promise((done, reject) => site.once('error', reject).listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${site.address().port}`;
    const label = `j1-${randomUUID()}`;
    const seedSpec = envSpec(input, label, origin);
    if (input['expect-code']) {
      const envFile = join(root, 'fault.env.json');
      await writeFile(envFile, JSON.stringify(seedSpec), { mode: 0o600 });
      const original = process.env.AGILELYNX_ENV;
      delete process.env.AGILELYNX_ENV;
      try {
        await assert.rejects(async () => {
          const session = await openWorkerSession({ envSpec: envFile, appDataDir: input.dir, headless: true }, 0, root);
          await session.close();
        }, { code: input['expect-code'] });
      } finally {
        if (original !== undefined) process.env.AGILELYNX_ENV = original;
      }
      console.log(JSON.stringify({ check: 'actual-app-denial', code: input['expect-code'] }));
      return;
    }
    const scope = await client.workspace(seedSpec);
    const selected = () => selectedProfiles(input, scope ?? client);
    const profiles = await selected();
    await runChild(input, root, seedSpec, 'seed', profiles, kernelProbe);
    const stopped = await selected();
    for (const [slot, profile] of stopped.entries()) {
      if (input['cli-baseline']) {
        const { stdout } = await exec(process.execPath, [
          packageCli, 'baseline', 'save', '--env', join(root, 'seed.env.json'), '--profile', input.profiles[slot], '--no-wait',
        ], { env: { ...process.env, AGILELYNX_APP_DATA_DIR: input.dir }, timeout: 300_000 });
        assert(stdout.includes('已保存基线'), 'baseline CLI did not report a saved baseline');
      } else {
        const state = JSON.parse(await readFile(join(root, `slot-${slot}.json`), 'utf8'));
        if (scope) await scope.putBaseline(profile, state);
        else await client.putBaseline(profile.id, state);
      }
    }
    console.log(JSON.stringify({ check: 'baseline-save', method: input['cli-baseline'] ? 'cli' : 'rest', stored: stopped.length }));
    for (const phase of ['first', 'second', 'failure']) {
      const name = `${label}-${phase}`;
      const expected = await runChild(input, root, envSpec(input, name, origin), phase, profiles, kernelProbe);
      if (input.mode === 'team') await checkTeamReport(discovery, scope, input, name, expected);
      else await checkPersonalReport(input, name, expected);
      await selected();
    }
  } finally {
    site.closeAllConnections();
    await new Promise((done) => site.close(done));
    await rm(root, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  console.error(`Real app acceptance failed: ${error?.code ?? 'assertion'}: ${error?.message}`);
  process.exitCode = 1;
}

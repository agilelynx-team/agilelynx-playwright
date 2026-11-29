import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { AppClient } from '@agilelynx/playwright';

// The driver can be copied into an independently installed tarball consumer.
const packageEntry = import.meta.resolve('@agilelynx/playwright');
const { readDiscovery } = await import(new URL('discovery.js', packageEntry));
const { openWorkerSession } = await import(new URL('session.js', packageEntry));
const packageCli = fileURLToPath(new URL('cli.js', packageEntry));

const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const cli = require.resolve('@playwright/test/cli');
const config = fileURLToPath(new URL('./acceptance.config.ts', import.meta.url));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function argumentsFor(args) {
  const { values } = parseArgs({ args, options: {
    'app-data-dir': { type: 'string' }, kernel: { type: 'string' }, major: { type: 'string' },
    build: { type: 'string' }, chromium: { type: 'string' }, mode: { type: 'string' },
    profile: { type: 'string', multiple: true }, workspace: { type: 'string' }, group: { type: 'string' },
    'output-root': { type: 'string' }, 'expect-code': { type: 'string' }, probe: { type: 'boolean' },
    'cli-baseline': { type: 'boolean' },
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
  return { ...values, mode, major, build, profiles, dir: resolve(values['app-data-dir']) };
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
  const { stdout } = await exec(input.kernel, ['--polychrome-probe'], { timeout: 15_000 });
  const facts = new Set(stdout.trim().split(/\s+/));
  for (const expected of ['brand=agilelynx', `chrome-major=${input.major}`, `kernel-build=${input.build}`]) {
    assert(facts.has(expected), `physical kernel probe is missing ${expected}`);
  }
  const kernel = (await client.kernels()).find((row) => row.major === input.major && row.build === input.build);
  assert(kernel?.chromiumVersion === input.chromium, 'GET /api/v1/kernels does not contain the expected exact build');
  console.log(JSON.stringify({ check: 'brand-kernel', major: kernel.major, build: kernel.build,
    chromium: kernel.chromiumVersion, source: kernel.source }));
  return { client, discovery };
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

async function runChild(input, root, spec, phase, profiles) {
  const envFile = join(root, `${phase}.env.json`);
  const reportFile = join(root, `${phase}.report.json`);
  const timing = join(root, `${phase}.timing.json`);
  await writeFile(envFile, JSON.stringify(spec), { mode: 0o600 });
  const env = {
    ...process.env, AGILELYNX_APP_DATA_DIR: input.dir, AGILELYNX_ENV: envFile, FORCE_COLOR: '0',
    PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile, AGILELYNX_J1_TIMING: timing, AGILELYNX_J1_PHASE: phase,
    AGILELYNX_J1_ORIGIN: spec.baseUrl, AGILELYNX_J1_MODE: input.mode,
    AGILELYNX_J1_CHROMIUM: input.chromium, AGILELYNX_J1_BUILD: String(input.build),
    AGILELYNX_J1_PROFILES: JSON.stringify(profiles.map(({ id, name }) => ({ id, name }))),
    AGILELYNX_J1_STATE_DIR: root,
  };
  delete env.NO_COLOR;
  let exit = 0;
  try {
    await exec(process.execPath, [cli, 'test', '-c', config, '--output', join(root, phase)], {
      env, timeout: 360_000, maxBuffer: 2_000_000,
    });
  } catch (error) {
    exit = error.code;
    const lines = String(error.stdout ?? '').split('\n').filter((line) => line.startsWith('[agilelynx]'));
    if (phase !== 'failure' || exit !== 1) {
      throw new Error(`${phase}: Playwright exited ${exit}. ${lines.join(' ')}`, { cause: error });
    }
  }
  assert.equal(exit, phase === 'failure' ? 1 : 0, `${phase} exit code`);
  const report = JSON.parse(await readFile(reportFile, 'utf8'));
  const results = [];
  const visit = (suite) => {
    for (const nested of suite.suites ?? []) visit(nested);
    for (const item of suite.specs ?? []) for (const test of item.tests ?? []) results.push(...test.results);
  };
  report.suites.forEach(visit);
  const count = phase === 'seed' ? 1 : 2;
  for (const slot of [0, 1]) {
    const slotResults = results.filter((row) => row.parallelIndex === slot);
    assert.equal(slotResults.length, count, `${phase}: missing tests for worker slot ${slot}`);
    assert.equal(new Set(slotResults.map((row) => row.workerIndex)).size, 1, `${phase}: worker slot restarted unexpectedly`);
  }
  assert.equal(results.filter((row) => row.status === 'passed').length, 2 * count - (phase === 'failure' ? 1 : 0));
  if (phase === 'failure') {
    assert(results.some((row) => row.errors?.some(({ message }) => message?.includes('deliberate acceptance exit-code sentinel'))));
  }
  const { reporterEndMs } = phase === 'seed' ? { reporterEndMs: null } : JSON.parse(await readFile(timing, 'utf8'));
  if (phase !== 'seed') assert(Number.isFinite(reporterEndMs) && reporterEndMs <= 5_000, 'reporter exceeded five seconds');
  console.log(JSON.stringify({ check: 'browser-workers', phase, workers: 2, exit, reporterEndMs }));
}

// The current personal REST contract can write reports. Read the dedicated app's persisted rows in read-only mode.
const readPersonal = `
import json, sqlite3, sys
from pathlib import Path
db = Path(sys.argv[1]).resolve()
with sqlite3.connect(db.as_uri() + '?mode=ro', uri=True) as c:
    c.row_factory = sqlite3.Row
    rows = c.execute("""SELECT r.id, r.workers, r.status, p.kernel_major, p.kernel_build, p.chromium_version, p.mode
        FROM run_projects p JOIN runs r ON r.id=p.run_id
        WHERE json_extract(p.env_spec_snapshot, '$.name')=?""", (sys.argv[2],)).fetchall()
    result = [{**dict(r), "signals": [dict(s) for s in c.execute(
        "SELECT parallel_index,profile_name,status,attachments FROM run_signals WHERE run_id=? ORDER BY seq", (r["id"],))]}
        for r in rows]
print(json.dumps(result))
`;

async function checkPersonalReport(input, name, status, profiles) {
  const { stdout } = await exec(process.platform === 'win32' ? 'python' : 'python3',
    ['-c', readPersonal, join(input.dir, 'agilelynx.db'), name], { timeout: 10_000 });
  const rows = JSON.parse(stdout);
  assert.equal(rows.length, 1, 'one actual persisted report per unique scenario');
  const row = rows[0];
  assert.equal(row.status, status);
  assert.equal(row.workers, 2);
  assert.equal(row.kernel_major, input.major);
  assert.equal(row.kernel_build, input.build);
  assert.equal(row.chromium_version, input.chromium);
  assert.equal(row.mode, 'agilelynx');
  assert.equal(row.signals.length, 4);
  for (const signal of row.signals) {
    assert.equal(signal.profile_name, profiles[signal.parallel_index]?.name, 'signal profile index');
    const attachment = JSON.parse(signal.attachments ?? 'null')?.find((item) => item.name === 'acceptance');
    assert.equal(attachment?.contentType, 'text/plain');
    assert.equal(await readFile(attachment.path, 'utf8'), `agilelynx-acceptance:${signal.parallel_index}\n`);
  }
  console.log(JSON.stringify({ check: 'app-persisted-report', status, signals: row.signals.length, attachmentPaths: 4 }));
}

async function eventually(read, accept, message) {
  const deadline = performance.now() + 15_000;
  do {
    const value = await read();
    if (accept(value)) return value;
    await delay(250);
  } while (performance.now() < deadline);
  throw new Error(message);
}

async function checkTeamReport(discovery, scope, input, name, status, profiles) {
  const prefix = `/workspaces/${input.workspace}/groups/${input.group}/runs`;
  const get = async (path, binary = false) => {
    const response = await fetch(`http://127.0.0.1:${discovery.port}/api/v1${path}`, {
      headers: { authorization: `Bearer ${discovery.token}`, 'x-agilelynx-context': scope.contextId },
      redirect: 'error', signal: AbortSignal.timeout(3_000),
    });
    assert(response.ok, `GET team report endpoint returned HTTP ${response.status}`);
    return binary ? response.text() : response.json();
  };
  const run = await eventually(async () => {
    const page = await get(`${prefix}?limit=100`);
    return page.items.find((item) => item.projects?.some((project) => project.envSpec?.name === name));
  }, (value) => value?.status === status, 'actual team report was not visible with the expected outcome');
  assert(uuid.test(run.id), 'unexpected report identity');
  const detail = await get(`${prefix}/${run.id}`);
  const usage = detail.profileUsages;
  assert.equal(usage.length, 2, 'expected two actual app start usages');
  for (const item of usage) {
    assert.equal(item.profileId, profiles[item.parallelIndex]?.id);
    assert(item.stateRevision === null || typeof item.stateRevision === 'string', 'actual revision must retain wire shape');
  }
  const { items } = await eventually(() => get(`${prefix}/${run.id}/signals?limit=50`),
    ({ items }) => items.length === 4 && items.every((row) => row.attachments?.some((a) =>
      a.name === 'acceptance' && a.syncState === 'ready')), 'four ready synced test attachments were not visible');
  for (const signal of items) {
    assert.equal(signal.profileUsageId, usage.find((item) => item.parallelIndex === signal.parallelIndex)?.id);
    const attachment = signal.attachments.find((a) => a.name === 'acceptance');
    assert(uuid.test(attachment.attachmentId));
    assert.equal(attachment.signalSeq, signal.seq);
    assert.equal(await get(`${prefix}/${run.id}/attachments/${attachment.attachmentId}`, true),
      `agilelynx-acceptance:${signal.parallelIndex}\n`);
  }
  console.log(JSON.stringify({ check: 'app-team-report', status, signals: items.length, actualUsages: 2, downloaded: 4 }));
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
  const { client, discovery } = await preflight(input);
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
    await runChild(input, root, seedSpec, 'seed', profiles);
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
      const status = phase === 'failure' ? 'failed' : 'passed';
      await runChild(input, root, envSpec(input, name, origin), phase, profiles);
      if (input.mode === 'team') await checkTeamReport(discovery, scope, input, name, status, profiles);
      else await checkPersonalReport(input, name, status, profiles);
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

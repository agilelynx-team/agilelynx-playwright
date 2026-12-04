import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { AppClient } from '@agilelynx/playwright';
import { verifyUsageIdentities } from './usage-evidence.mjs';

const exec = promisify(execFile);
const config = fileURLToPath(new URL('./playwright.config.ts', import.meta.url));
const opts = parseArgs({ options: { 'app-bin': { type: 'string' }, kernel: { type: 'string' }, witness: { type: 'string' },
  node: { type: 'string' }, 'playwright-cli': { type: 'string' }, 'stagger-starts': { type: 'boolean', default: false } } }).values;
for (const name of ['app-bin', 'kernel', 'witness', 'node', 'playwright-cli']) opts[name] = await realpath(opts[name]);
const digest = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');
const syntheticSecret = /m3-[a-z]+-[a-f0-9-]{36}/;
const profiles = ['M3 capture A', 'M3 capture B'];
const note = (check, facts) => console.log(JSON.stringify({ check, ...facts }));
const isolatedEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !key.startsWith('AGILELYNX_') && !key.startsWith('PLAYWRIGHT_') && !key.startsWith('PW_')));

function site() {
  const digests = new Map();
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const label = url.pathname.slice(1);
    if (label === 'witness' && request.method === 'POST') {
      let raw = '';
      request.on('data', (chunk) => { raw += chunk; if (raw.length > 900) request.destroy(); });
      request.on('end', () => {
        try {
          const { attempt, page, session, local } = JSON.parse(raw);
          if (!/^(ordinary|authorized)-[0-9]+-[01]$/.test(attempt) ||
              !['main', 'sibling', 'context', 'foreign', 'closed'].includes(page) ||
              ![session, local].every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) ||
              digests.has(`${attempt}/${page}`)) throw Error();
          digests.set(`${attempt}/${page}`, { session, local });
          response.writeHead(204).end();
        } catch { response.writeHead(400).end(); }
      });
      return;
    }
    if (!['main', 'sibling', 'context', 'foreign', 'closed'].includes(label)) return response.writeHead(404).end();
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(`<!doctype html><title>${label}</title>
      <script>(async()=>{const session='${label}:m3-tab-' + crypto.randomUUID(), local='${label}:m3-shared-' + crypto.randomUUID();
      sessionStorage.setItem('m3_view', session); localStorage.setItem('m3_local', local);
      const hash=async(value)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(byte=>byte.toString(16).padStart(2,'0')).join('');
      const result=await fetch('/witness',{method:'POST',body:JSON.stringify({attempt:new URL(location.href).searchParams.get('attempt'),page:'${label}',session:await hash(session),local:await hash(local)})});
      if(result.status===204)document.documentElement.dataset.witness='ready';})();</script>`);
  });
  return { server, digests };
}

function launch(binary, args, env, stdio = 'ignore') {
  const child = spawn(binary, args, { env, stdio });
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return { child, closed };
}

async function eventually(check, message) {
  const deadline = performance.now() + 15_000;
  do {
    const found = await check().catch(() => undefined);
    if (found) return found;
    await delay(75);
  } while (performance.now() < deadline);
  throw new Error(message);
}

const databaseCheck = `
import hashlib, json, pathlib, re, sqlite3, sys, zipfile
database=pathlib.Path(sys.argv[1]); artifacts=pathlib.Path(sys.argv[2])
pattern=re.compile(rb'm3-[a-z]+-[a-f0-9-]{36}')
for path in artifacts.rglob('*'):
    if not path.is_file(): continue
    raw=path.read_bytes()
    assert not pattern.search(raw), 'synthetic captured value leaked into a normal output'
    if path.suffix == '.zip':
        with zipfile.ZipFile(path) as zipped:
            for entry in zipped.infolist():
                assert not pattern.search(zipped.read(entry)), 'synthetic captured value leaked into a trace member'
for file in (database, database.with_name(database.name+'-wal')):
    if file.exists(): assert not pattern.search(file.read_bytes()), 'synthetic captured value is plaintext in the App database'
con=sqlite3.connect(database.as_uri()+'?mode=ro', uri=True)
con.row_factory=sqlite3.Row
runs=[dict(row) for row in con.execute('SELECT id,status FROM runs ORDER BY rowid')]
usages=[dict(row) for row in con.execute('SELECT u.id,u.project,u.worker_index,u.parallel_index,u.profile_id,u.kernel_build,u.chromium_version,u.revoked,c.run_id FROM failure_capture_usages u JOIN failure_captures c ON c.id=u.capture_id')]
for row in usages:
    row['usageFingerprint']=hashlib.sha256(row.pop('id').encode()).hexdigest()
stages=[dict(row) for row in con.execute('SELECT s.attempt,length(s.ciphertext) AS encrypted_bytes,s.expires_at-s.issued_at AS retention,b.seq,rs.status AS signal_status,rs.test_id,rs.retry,rs.parallel_index,u.worker_index,u.profile_id,c.run_id FROM failure_capture_stages s JOIN failure_captures c ON c.id=s.capture_id JOIN failure_capture_usages u ON u.id=s.usage_id LEFT JOIN failure_capture_bindings b ON b.stage_id=s.id LEFT JOIN run_signals rs ON rs.run_id=c.run_id AND rs.seq=b.seq')]
print(json.dumps(dict(runs=runs,usages=usages,stages=stages)))`;

const scratch = await mkdtemp(join(tmpdir(), 'agilelynx-package-m3-'));
const sites = [site(), site()];
const servers = sites.map(({ server }) => server);
let host;
let appOrigin;
try {
  const origins = await Promise.all(servers.map(async (server) => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}`;
  }));
  const isolated = join(scratch, 'host');
  await mkdir(isolated, { mode: 0o700 });
  host = launch(opts['app-bin'], ['serve-fixture', '--kernel', opts.kernel, ...profiles.flatMap((profile) => ['--profile', profile]),
    '--failure-capture-origin', origins[0]], { ...isolatedEnv, AGILELYNX_TEAM_FIXTURE_ROOT: isolated,
    AGILELYNX_TEAM_LOCAL: '1', AGILELYNX_API_BASE: 'http://127.0.0.1:9' });
  const data = join(isolated, 'desktop', 'data');
  const client = await eventually(() => AppClient.connect(data, { timeoutMs: 500 }), 'owned API discovery failed');
  assert.equal(client.apiVersion, 2);
  const port = (await readFile(join(data, 'api_port'), 'utf8')).trim();
  assert(/^[0-9]{1,5}$/.test(port));
  appOrigin = `http://127.0.0.1:${port}`;
  const grant = (await readFile(join(data, 'failure_capture_grant'), 'utf8')).trim();
  const bearer = (await readFile(join(data, 'api_token'), 'utf8')).trim();
  assert(/^[a-f0-9-]{36}$/.test(grant));
  const appProfiles = await client.profiles();
  assert.deepEqual(appProfiles.map(({ name }) => name).sort(), profiles);
  const profileBySlot = profiles.map(name => appProfiles.find(profile => profile.name === name).id);
  const spec = join(scratch, 'm3.env.json');
  await writeFile(spec, JSON.stringify({ version: 1, name: 'M3 capture', kernelMajor: 152, profiles }), { mode: 0o600 });

  for (const granted of [false, true]) {
    const output = join(scratch, granted ? 'authorized' : 'ordinary');
    const phase = granted ? 'authorized' : 'ordinary';
    await mkdir(output, { mode: 0o700 });
    const observations = join(output, 'observations.jsonl');
    const report = join(output, 'report.json');
    const child = launch(opts.node, [opts['playwright-cli'], 'test', '-c', config], {
      ...isolatedEnv, ...(granted ? { AGILELYNX_FAILURE_CAPTURE_GRANT: grant } : {}), AGILELYNX_APP_DATA_DIR: data,
      AGILELYNX_ENV: spec, M3_ALLOWED: origins[0], M3_FOREIGN: origins[1], M3_APP_ORIGIN: appOrigin,
      M3_PHASE: phase,
      ...(opts['stagger-starts'] ? { M3_START_GATE: join(output, 'protected-start-in-progress') } : {}),
      M3_HOST_PID: String(host.child.pid), M3_WITNESS: opts.witness, M3_KERNEL: opts.kernel, M3_OBSERVATIONS: observations,
      M3_TEST_OUTPUT: join(output, 'artifacts'), PLAYWRIGHT_JSON_OUTPUT_FILE: report,
    }, ['ignore', 'pipe', 'pipe']);
    const runs = [];
    child.child.stdout.on('data', (chunk) => runs.push(chunk));
    child.child.stderr.on('data', (chunk) => runs.push(chunk));
    const timeout = setTimeout(() => child.child.kill('SIGTERM'), 100_000);
    try { assert.deepEqual(await child.closed, { code: 1, signal: null }, 'installed Playwright did not preserve exit 1'); }
    finally { clearTimeout(timeout); }
    const consoleText = Buffer.concat(runs).toString('utf8');
    assert(!consoleText.includes(grant) && !consoleText.includes(bearer) && !syntheticSecret.test(consoleText));
    const resultText = await readFile(report, 'utf8');
    assert(!resultText.includes(grant) && !resultText.includes(bearer) && !syntheticSecret.test(resultText));
    const result = JSON.parse(resultText);
    const entries = (await readFile(observations, 'utf8')).trim().split('\n').map(JSON.parse);
    const cases = entries.filter(({ type }) => type === 'case');
    const starts = entries.filter(({ type }) => type === 'start');
    const stages = entries.filter(({ type }) => type === 'stage');
    const confirmations = entries.filter(({ type }) => type === 'confirmation');
    const { stdout } = await exec('python3', ['-B', '-c', databaseCheck, join(data, 'agilelynx.db'), output]);
    const persisted = JSON.parse(stdout);
    const binds = persisted.stages.filter(({ seq }) => Number.isInteger(seq)).length;
    const first = cases.filter(({ retry }) => retry === 0);
    const firstStarts = starts.filter(({ worker }) => first.some((item) => item.worker === worker));
    const firstStartOverlapMs = firstStarts.length === 2 ?
      Math.min(...firstStarts.map(({ headersAt }) => headersAt)) - Math.max(...firstStarts.map(({ sentAt }) => sentAt)) : undefined;
    const retries = cases.filter(({ retry }) => retry === 1);
    const retrySlotChanges = retries.filter(row => first.some(original =>
      original.testId === row.testId && original.slot !== row.slot)).length;
    note('real-api2-run-observation', { phase, startSchedule: granted && opts['stagger-starts'] ? 'fixture-staggered' : 'normal',
      starts: starts.length, nullUsage: starts.filter(({ hasUsage }) => !hasUsage).length,
      persistedUsages: persisted.usages.length, stages: stages.length, binds, firstStartOverlapMs, retrySlotChanges,
      startOutcomes: starts.map(({ hasUsage, slot, worker, status }) => ({ hasUsage, slot, worker, status,
        retry: cases.find((item) => item.worker === worker)?.retry })),
      stageOutcomes: stages.map(({ status, attempt: { workerIndex, parallelIndex, retry } }) => ({ status, workerIndex, parallelIndex, retry })),
    });
    assert.equal(cases.length, 4, 'unexpected number of attempts in installed tests');
    assert.equal(starts.length, 4, 'unexpected number of actual starts');
    assert.equal(new Set(first.map(({ slot }) => slot)).size, 2);
    assert.equal(new Set(first.map(({ profileId }) => profileId)).size, 2);
    if (granted && !opts['stagger-starts']) assert(firstStartOverlapMs > 0, 'two initial start requests did not overlap');
    assert.equal(retries.length, 2);
    assert(retries.every(row => first.some(original => original.testId === row.testId && original.worker !== row.worker)));
    assert(cases.every(({ slot, profileId }) => profileBySlot[slot] === profileId), 'each actual slot must use its assigned Profile');
    for (const start of starts) {
      assert.equal(start.hasExtension, granted);
      assert.equal(start.hasLaunch, granted);
      assert.equal(start.status, 200);
      assert.equal(start.hasUsage, granted, 'each authorized actual start must return its own Usage');
      assert(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(start.endpoint));
      await eventually(async () => {
        try { await (await fetch(start.endpoint, { signal: AbortSignal.timeout(450) })).body?.cancel(); }
        catch (error) { return error.cause?.code === 'ECONNREFUSED'; }
        return false;
      }, 'owned browser CDP did not close');
    }
    assert.equal(result.stats.expected, 0);
    assert.equal(result.stats.flaky, 1);
    assert.equal(result.stats.unexpected, 1);
    assert(resultText.includes('M3 original retry sentinel') && resultText.includes('M3 original context sentinel'));
    assert.equal(stages.length, granted ? 3 : 0);
    assert(confirmations.every(({ exact, sameEndpoint }) => exact && sameEndpoint));
    if (!granted) assert.equal(confirmations.length, 0);
    if (granted) {
      const mixed = cases.find(({ title }) => title === 'authorized popup and successful retry');
      assert(mixed);
      for (const row of stages) {
        assert(row.status === 201 && row.exact && row.shared && row.distinct && row.nativeCookieMissing && row.cookieValues === 0);
        assert(starts.some((start) => start.worker === row.attempt.workerIndex && start.slot === row.attempt.parallelIndex && start.hasUsage));
        assert(confirmations.some(({ worker, hasUsage }) => worker === row.attempt.workerIndex && hasUsage));
        const popup = row.attempt.testId === mixed.testId;
        const expected = popup ? ['main', 'sibling'] : ['context'];
        assert.deepEqual(row.pages.map(({ label }) => label), expected);
        const attempt = `${phase}-${row.attempt.workerIndex}-${row.attempt.retry}`;
        for (const item of row.pages) assert.equal(item.digest === sites[0].digests.get(`${attempt}/${item.label}`)?.session, true);
        assert.equal(row.localDigest === sites[0].digests.get(`${attempt}/${popup ? 'sibling' : 'closed'}`)?.local, true);
        if (popup) assert.equal(row.attempt.retry, 0);
        else assert(sites[1].digests.has(`${attempt}/foreign`) && row.missing.includes('originChanged') && row.missing.includes('pageClosed'));
      }
    }
    const timed = entries.filter(({ type }) => type === 'reporter');
    assert.equal(timed.length, 1);
    assert(timed[0].status === 'failed' && timed[0].elapsed < 5_000);
    assert.equal(persisted.runs.length, granted ? 2 : 1);
    assert(persisted.runs.every(({ status }) => status === 'failed'));
    if (!granted) assert.equal(persisted.usages.length, 0);
    assert.equal(persisted.stages.length, stages.length);
    if (granted) {
      const runId = persisted.runs[1].id;
      verifyUsageIdentities(starts, confirmations, persisted.usages);
      const usageSlots = persisted.usages.map(row => [row.worker_index, row.parallel_index, row.profile_id]);
      const caseSlots = cases.map(row => [row.worker, row.slot, row.profileId]);
      assert.deepEqual(usageSlots.sort((left, right) => left[0] - right[0]),
        caseSlots.sort((left, right) => left[0] - right[0]), 'persisted Usage must identify each actual worker and Profile');
      assert(persisted.usages.every(({ run_id, kernel_build, chromium_version, project }) => run_id === runId && kernel_build === 0 &&
        chromium_version === '152.0.7977.140' && project === 'capture'));
      assert.equal(new Set(persisted.stages.map(({ seq }) => seq)).size, stages.length);
      for (const stage of persisted.stages) {
        const attempt = JSON.parse(stage.attempt);
        assert(stages.some((row) => row.attempt.caseAttemptId === attempt.caseAttemptId));
        assert(attempt.testId === stage.test_id && attempt.retry === stage.retry && attempt.parallelIndex === stage.parallel_index);
        assert(stage.worker_index === attempt.workerIndex && cases.some((row) => row.worker === stage.worker_index && row.profileId === stage.profile_id));
        assert(stage.run_id === runId && stage.signal_status === 'failed' && stage.encrypted_bytes > 28 && stage.retention === 86_400);
      }
    }
    note(granted ? 'real-api2-authorized' : 'real-api2-no-grant', { starts: starts.length, workers: 2,
      returnedUsages: starts.filter(({ hasUsage }) => hasUsage).length, expectedExit: 1, stages: stages.length,
      binds, exactConfirmations: confirmations.length, persistedUsageIdentitiesMatched: granted,
      reporterMs: Math.round(timed[0].elapsed),
      startSchedule: granted && opts['stagger-starts'] ? 'fixture-staggered' : 'normal' });
  }
  note('fixed-executables', { kernel: await digest(opts.kernel), app: await digest(opts['app-bin']) });
} finally {
  try {
    if (host) {
      if (host.child.exitCode === null && host.child.signalCode === null) host.child.kill('SIGTERM');
      const exited = await Promise.race([host.closed, delay(15_000, undefined, { ref: false })]);
      if (!exited) {
        host.child.kill('SIGKILL');
        await host.closed;
        throw Error('owned App fixture did not stop normally');
      }
      assert.deepEqual(exited, { code: 0, signal: null });
      if (appOrigin) await assert.rejects(fetch(appOrigin + '/api/v1/status', { signal: AbortSignal.timeout(2000) }),
        error => error.cause?.code === 'ECONNREFUSED');
    }
  } finally {
    await Promise.all(servers.filter((server) => server.listening).map((server) => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    })));
    await rm(scratch, { recursive: true, force: true });
  }
  note('cleanup', { hostExit: host?.child.exitCode, listenerClosed: !!appOrigin, privateDirectoryRemoved: true });
}

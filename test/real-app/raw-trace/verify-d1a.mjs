// Run from an independent tarball installation. The declarations are synthetic.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, request as requestHttp } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs, promisify } from 'node:util';

const options = parseArgs({ options: {
  'app-bin': { type: 'string' }, vectors: { type: 'string' }, 'sample-zip': { type: 'string' }, out: { type: 'string' },
} }).values;
assert(options['app-bin'] && options.vectors && options['sample-zip'] && options.out);
const entry = import.meta.resolve('@agilelynx/playwright');
const { AppClient } = await import(entry);
const { rawTraceForClient } = await import(new URL('raw-trace-client.js', entry));
const { readDiscovery } = await import(new URL('discovery.js', entry));
const { digestFailureFile, fileSourcePeer, pinFailureFile } = await import(new URL('file-source-artifact.js', entry));
const nativeFetch = globalThis.fetch;
const exec = promisify(execFile);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fixture = (JSON.parse(await readFile(options.vectors, 'utf8'))).fixture;
const { seq, ...attempt } = fixture.signal;
const { workerIndex, ...ordinary } = attempt;
const sample = await realpath(options['sample-zip']);
const peer = fileSourcePeer();
const pin = pinFailureFile(sample);
assert(peer && pin, 'a native sample and an audited Playwright producer are required');
const digested = await digestFailureFile(sample, pin, 'trace', performance.now() + 2000, peer.version);
assert.equal(digested?.kind, 'trace', 'native sample version or bytes could not be verified');
const { bytes, sha256, playwrightVersion } = digested;
const fingerprint = { playwrightVersion, bytes, sha256 };
const declaration = { ...attempt, producer: 'playwright-test-native', ...fingerprint };
const runBody = {
  workers: 1, playwrightVersion: fingerprint.playwrightVersion, packageVersion: 'd1a-consumer-fixture',
  projects: [{ project: attempt.project, mode: 'fallback', profiles: [], kernelMajor: 152,
    envSpec: { version: 1, name: 'Raw Trace fixture', profiles: ['fixture'], kernelMajor: 152 } }],
};
const binary = await realpath(options['app-bin']);
const evidencePath = resolve(options.out);
const scratch = await mkdtemp(join(await realpath(new URL('.', import.meta.url)), 'd1a-private-'));
const hosts = [];
const cancelled = () => new AbortController().signal;
const local = port => `http://127.0.0.1:${port}`;

async function stopped(port) {
  const socket = connect(port, '127.0.0.1');
  socket.setTimeout(500, () => socket.destroy(new Error('listener shutdown check timed out')));
  try {
    await assert.rejects(once(socket, 'connect'), { code: 'ECONNREFUSED' });
  } finally { socket.destroy(); }
}

async function startHost(api) {
  const root = join(scratch, `api${api}`);
  await mkdir(root, { mode: 0o700 });
  const dir = join(root, 'desktop', 'data');
  const child = spawn(binary, ['serve-raw-trace-fixture', '--root', root, '--api', String(api)], { stdio: 'ignore' });
  const exit = once(child, 'exit');
  exit.catch(() => {});
  const host = { api, dir, child, exit };
  hosts.push(host);
  for (let polls = 0; polls < 320; polls++) {
    assert(child.exitCode === null && child.signalCode === null, 'fixture exited during startup');
    const discovery = await readDiscovery(dir).catch(() => undefined);
    if (discovery) {
      Object.assign(host, discovery);
      const { status, body } = await request(host, 'GET', '/status', undefined, { scoped: false, authenticated: false });
      assert.equal(status, 200);
      assert.equal(body.apiVersion, api);
      if (api === 3) {
        const context = await request(host, 'GET', '/context', undefined, { scoped: false });
        assert.equal(context.status, 200);
        assert.equal(context.body.accountId, null);
        host.context = context.body;
      }
      return host;
    }
    await delay(25);
  }
  throw new Error('fixture discovery timed out');
}

const prefix = host => host.context ? `/workspaces/${host.context.personalWorkspaceId}` : '';
async function request(host, method, path, body, { scoped = true, authenticated = true, context, badBearer = false } = {}) {
  const headers = {};
  if (authenticated) headers.authorization = `Bearer ${badBearer ? 'fixture-unauthorized' : host.token}`;
  if (scoped && host.context) headers['x-agilelynx-context'] = context ?? host.context.accountContextId;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await nativeFetch(local(host.port) + '/api/v1' + (scoped ? prefix(host) : '') + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(3000), redirect: 'error',
  });
  const text = await response.text();
  return { status: response.status, cache: response.headers.get('cache-control'), body: text && JSON.parse(text) };
}

async function clientAt(dir) {
  const app = await AppClient.connect(dir);
  return { app, scope: await app.workspace() };
}

async function newRun(client, existingId) {
  const { app, scope } = client;
  const id = existingId ?? (scope ? (await scope.registerRun(runBody)).id : await app.createRun(runBody));
  const trace = await app[rawTraceForClient](id, scope);
  assert(trace && await trace.probe(cancelled()), 'installed package did not negotiate the real source service');
  return { id, trace, reporting: scope ?? app };
}

async function signal(run, sequence, metadata = ordinary, hasWorker = true) {
  const batch = { trace: run.trace, workers: new Map([[sequence, workerIndex]]), sent: new Set() };
  if (hasWorker) {
    await run.reporting.postSignals(run.id, [{ seq: sequence, ...metadata }], batch);
    assert(batch.sent.has(sequence), 'installed client did not decorate the original signal');
  } else {
    await run.reporting.postSignals(run.id, [{ seq: sequence, ...metadata }]);
  }
}

const put = (run, sequence = seq, value = attempt, digest = fingerprint) =>
  run.trace.register(value, sequence, digest, performance.now() + 2000, cancelled());

async function direct(host) {
  const wire = [];
  globalThis.fetch = async (url, init) => {
    const response = await nativeFetch(url, init);
    const path = new URL(url).pathname;
    if (path.includes('/raw-trace-sources')) {
      const { status } = response;
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('x-agilelynx-context'), host.context?.accountContextId ?? null);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      if (init.method === 'GET') assert.equal(init.body, undefined);
      if (init.method === 'PUT') assert.equal(headers.get('content-type'), 'application/json');
      const parsed = await response.clone().json();
      wire.push({ method: init.method, status, code: parsed.error?.code });
    }
    assert(!/\/profiles\/.*\/start|\/failure-capture(?:\/|$)/.test(path), 'unexpected profile or identity-capture request');
    return response;
  };
  try {
    const client = await clientAt(host.dir);
    assert.equal(client.app.apiVersion, host.api);
    const run = await newRun(client);
    await signal(run, seq);
    await signal(run, seq + 1, ordinary, false);
    await signal(run, seq + 2);
    await run.reporting.patchRun(run.id, { status: 'failed' });
    assert.equal(await put(run), true);
    assert.equal(await put(run), true);
    assert.equal(await put(run, seq, attempt, { ...fingerprint, sha256: sha('different synthetic fingerprint') }), false);
    assert.equal(await put(run, seq, { ...attempt, retry: attempt.retry + 1 }), false);
    assert.equal(await put(run, seq, { ...attempt, workerIndex: workerIndex + 1 }), false);
    assert.equal(await put(run, seq, { ...attempt, parallelIndex: attempt.parallelIndex + 1 }), false);
    assert.equal(await put(run, seq + 1), false);
    assert.equal(await put(run, seq + 9), false);
    await signal(run, seq + 2, { ...ordinary, retry: ordinary.retry + 1 });
    await signal(run, seq + 2);
    assert.equal(await put(run, seq + 2), false);
    const expected = [[201, undefined], [200, undefined], [409, 'raw_trace_source_conflict'],
      [409, 'raw_trace_signal_changed'], [409, 'raw_trace_signal_changed'], [409, 'raw_trace_signal_changed'], [404, 'raw_trace_signal_missing'],
      [404, 'raw_trace_signal_missing'], [409, 'raw_trace_signal_changed']];
    const path = `/runs/${run.id}/raw-trace-sources/${seq}`;
    const bearer = await request(host, 'PUT', path, declaration, { badBearer: true });
    assert.deepEqual([bearer.status, bearer.body.error.code], [401, 'unauthorized']);
    if (host.api === 3) {
      const stale = await request(host, 'PUT', path, declaration, { context: randomUUID() });
      assert.deepEqual([stale.status, stale.body.error.code], [403, 'local_scope_changed']);
      assert.equal((await request(host, 'GET', '/raw-trace-sources', undefined, { scoped: false })).status, 404);
    }
    const legacyProbe = await request(host, 'GET', '/failure-capture-file-sources');
    assert.equal(legacyProbe.status, 200);
    assert.deepEqual(legacyProbe.body, { version: 'failure-file-source-v1' });
    const legacyPut = await request(host, 'PUT', `/runs/${run.id}/failure-capture/file-sources/${seq}/trace`, {
      captureId: randomUUID(), stageId: randomUUID(), ...fingerprint,
    });
    assert.equal(legacyPut.status, 404);
    assert.equal(await put(run), true);
    expected.push([200, undefined]);
    assert.deepEqual(wire.filter(row => row.method === 'GET').map(row => row.status), [200]);
    const results = wire.filter(row => row.method === 'PUT').map(row => [row.status, row.code]);
    assert.deepEqual(results, expected);
    run.trace.close();
    return { id: run.id, wire, invalidBearer: bearer.status, staleContext: host.api === 3 ? 403 : null,
      m3Capability: legacyProbe.body.version, m3WithoutStage: { status: legacyPut.status, code: legacyPut.body.error.code } };
  } finally {
    globalThis.fetch = nativeFetch;
  }
}

// Forward the complete request. Drop the first real commit receipt only after reading it from App.
async function disconnected(host) {
  const records = [];
  const dir = join(scratch, `proxy-api${host.api}`);
  await mkdir(dir, { mode: 0o700 });
  const relay = createServer((req, res) => {
    const tracked = req.method === 'PUT' && req.url.includes('/raw-trace-sources/');
    const hash = createHash('sha256');
    let digest;
    if (tracked) req.on('data', bytes => hash.update(bytes)).on('end', () => { digest = hash.digest('hex'); });
    const upstream = requestHttp({ hostname: '127.0.0.1', port: host.port, path: req.url, method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${host.port}` } }, reply => {
      if (tracked) records.push({ status: reply.statusCode, requestSha256: digest, dropped: records.length === 0 });
      if (tracked && records.length === 1) {
        reply.resume();
        reply.once('end', () => res.destroy());
        return;
      }
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    upstream.once('error', () => res.destroy());
    req.once('aborted', () => upstream.destroy());
    req.pipe(upstream);
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const port = relay.address().port;
  try {
    await writeFile(join(dir, 'api_port'), String(port), { mode: 0o600 });
    await writeFile(join(dir, 'api_token'), host.token, { mode: 0o600 });
    const client = await clientAt(dir);
    const run = await newRun(client);
    await signal(run, seq);
    assert.equal(await put(run), true, 'installed package could not confirm a lost commit receipt');
    assert.deepEqual(records.map(row => [row.status, row.dropped]), [[201, true], [200, false]]);
    const expected = sha(JSON.stringify(declaration));
    assert(records.every(row => row.requestSha256 === expected), 'confirmation did not reuse the original PUT bytes');
    run.trace.close();
    return records;
  } finally {
    await new Promise(resolveClose => { relay.close(resolveClose); relay.closeAllConnections(); });
    await stopped(port);
  }
}

async function sealed(host) {
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  if (host.context) assert.match(host.context.accountContextId, uuid);
  // The anonymous personal workspace has a routed UUID and a null storage workspace ID.
  const context = host.context ? `w.context_id = '${host.context.accountContextId}'` : 'w.context_id IS NULL';
  const sql = `
    SELECT count(*) AS sources,
      sum(typeof(declaration) = 'blob' AND length(declaration) > 0) AS blobs,
      sum(instr(declaration, X'${fingerprint.sha256}') > 0
        OR instr(declaration, CAST('${fingerprint.sha256}' AS BLOB)) > 0) AS plaintext,
      sum(w.boot_id <> '' AND w.account_id IS NULL AND w.workspace_id IS NULL AND ${context}) AS original_writers,
      sum(s.seq = ${seq} AND s.worker_index = ${workerIndex} AND s.revoked = 0) AS original_signals,
      (SELECT count(*) FROM failure_capture_stages) AS stages,
      (SELECT count(*) FROM failure_capture_file_sources) AS m3_sources
    FROM raw_trace_sources r
    JOIN raw_trace_writers w ON w.run_id = r.run_id
    JOIN raw_trace_signals s ON s.run_id = r.run_id AND s.seq = r.seq`;
  const { stdout } = await exec('sqlite3', ['-readonly', '-json', join(host.dir, 'agilelynx.db'), sql], { timeout: 3000 });
  const rows = JSON.parse(stdout);
  assert.deepEqual(rows, [{ sources: 2, blobs: 2, plaintext: 0, original_writers: 2, original_signals: 2, stages: 0, m3_sources: 0 }]);
  return rows[0];
}

async function stopHosts() {
  for (const host of hosts) if (host.child.exitCode === null && host.child.signalCode === null) host.child.kill('SIGINT');
  const results = await Promise.allSettled(hosts.map(async host => {
    let timer;
    const late = new Promise(resolveLate => { timer = setTimeout(() => resolveLate(true), 6500); });
    try {
      if (await Promise.race([host.exit.then(() => false), late])) {
        host.child.kill('SIGKILL');
        await host.exit;
        throw new Error('isolated App did not stop in time');
      }
      const [code, signalName] = await host.exit;
      assert.deepEqual([code, signalName], [0, null]);
      if (host.port) await stopped(host.port);
    } finally { clearTimeout(timer); }
  }));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
}

const results = [];
try {
  const api2 = await startHost(2);
  const api3 = await startHost(3);
  const first = await direct(api2);
  const second = await direct(api3);
  for (const [host, base, foreign] of [[api2, first, second], [api3, second, first]]) {
    const foreignRun = await newRun(await clientAt(host.dir), foreign.id);
    assert.equal(await put(foreignRun), false);
    foreignRun.trace.close();
    const hidden = await request(host, 'PUT', `/runs/${foreign.id}/raw-trace-sources/${seq}`, declaration);
    assert.deepEqual([hidden.status, hidden.body.error.code], [404, 'run_not_found']);
    const { id: _discarded, ...evidence } = base;
    results.push({ api: host.api, ...evidence, foreignWriter: [hidden.status, hidden.body.error.code],
      disconnect: await disconnected(host), sqlite: await sealed(host) });
  }
} finally {
  try { await stopHosts(); } finally { await rm(scratch, { recursive: true, force: true }); }
}
await writeFile(evidencePath, JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
  appBinarySha256: sha(await readFile(binary)), rawSample: fingerprint, provenance: 'synthetic-declaration', results,
  ownedListenersClosed: true, fixtureDataRemoved: true }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
console.log('D1a real REST round passed for both API modes with the installed client and synthetic declarations.');

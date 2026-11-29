import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { verifyWorkerTraffic } from './cloud-traffic.mjs';

const loopback = '127.0.0.1,localhost';
const env = { ...process.env, NO_PROXY: loopback, no_proxy: loopback };
const verifier = fileURLToPath(new URL('./verify.mjs', import.meta.url));

function start(bin, args, options) {
  const child = spawn(bin, args, options);
  const exited = new Promise((done) => {
    child.once('error', () => done({ code: null, spawnError: true }));
    child.once('close', (code) => done({ code, spawnError: false }));
  });
  return { child, exited };
}

function live(child) {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

async function finish(process_, requestedStop = false) {
  const { child, exited } = process_;
  if (requestedStop && live(child)) child.kill('SIGTERM');
  let outcome = await Promise.race([exited, delay(8000, null, { ref: false })]);
  if (outcome === null && live(child)) {
    child.kill('SIGTERM');
    outcome = await Promise.race([exited, delay(8000, null, { ref: false })]);
  }
  if (outcome === null && live(child)) child.kill('SIGKILL');
  return outcome ?? await exited;
}

async function waitFor(read, timeout, message, signal) {
  const deadline = performance.now() + timeout;
  do {
    signal.throwIfAborted();
    const value = await read();
    if (value) return value;
    await delay(75, undefined, { signal });
  } while (performance.now() < deadline);
  throw Error(message);
}

async function listenerClosed(origin) {
  if (!origin) return null;
  try {
    const response = await fetch(origin, { signal: AbortSignal.timeout(2000) });
    await response.body?.cancel();
    return false;
  } catch (error) {
    return error.cause?.code === 'ECONNREFUSED';
  }
}

async function runApp(options, origin, consumerLog, cloudLog, signal) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'tw1-attachment-host-'));
  const data = join(root, 'desktop', 'data');
  let port;
  const app = start(options['app-bin'], ['serve-fixture', '--kernel', options.kernel,
    '--fixture-email', 'tw1-attachments-owner@example.test', '--team-profile', 'TW1 worker A',
    '--fixture-attachments', '1'], {
    env: { ...env, AGILELYNX_TEAM_LOCAL: '1', AGILELYNX_API_BASE: origin,
      AGILELYNX_TEAM_FIXTURE_ROOT: root, AGILELYNX_APP_DATA_DIR: data },
    stdio: 'ignore',
  });
  try {
    port = await waitFor(async () => {
      assert(live(app.child), 'fixture app exited before discovery');
      const contents = await readFile(join(data, 'api_port'), 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      });
      const value = Number(contents.trim());
      return Number.isInteger(value) && value > 0 && value <= 65535 ? value : null;
    }, 15000, 'fixture app did not publish its port', signal);
    signal.throwIfAborted();
    const args = [verifier, data, String(app.child.pid), options.kernel, options.witness];
    if (options.supervised) args.push(options['app-bin']);
    const consumer = start(process.execPath, args, {
      env, signal, stdio: ['ignore', consumerLog.fd, consumerLog.fd],
    });
    const result = await consumer.exited;
    assert(result.code === 0, 'attachment consumer failed; see consumer.log');
  } finally {
    const { code } = await finish(app, true);
    const closed = await listenerClosed(port && `http://127.0.0.1:${port}/api/v1/status`);
    await rm(root, { recursive: true, force: true });
    await cloudLog({ check: 'fixed-app-shutdown', exit: code, listenerClosed: closed, scratchRemoved: true });
    assert(code === 0 && closed !== false, 'fixture app did not shut down cleanly');
  }
}

async function runFixture(options, consumerLog, cloudLog, signal) {
  const server = start(process.execPath, ['--import', 'tsx', 'scripts/binding-http-fixture.ts',
    '--team-workspaces', '1', '--port', '0', '--ttl-ms', '600000'], {
    env, cwd: options['server-dir'], stdio: ['ignore', 'pipe', 'ignore'],
  });
  let origin;
  let graceful = false;
  const stream = createInterface({ input: server.child.stdout });
  stream.on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event?.fixture_version !== 'tw1-http-v1') return;
    if (event.phase === 'ready' && /^http:\/\/127\.0\.0\.1:[0-9]+$/.test(event.origin)) origin = event.origin;
    if (event.phase === 'closed' && event.reason === 'shutdown') graceful = true;
  });
  try {
    await waitFor(() => {
      assert(live(server.child), 'Worker fixture exited before ready');
      return origin;
    }, 20000, 'Worker fixture did not become ready', signal);
    await cloudLog({ check: 'fixed-server-ready', kind: 'tw1-http-v1' });
    await runApp(options, origin, consumerLog, cloudLog, signal);
    const response = await fetch(`${origin}/__fixture/state`, {
      redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(5000), signal]),
    });
    assert(response.ok, 'Worker counters endpoint failed');
    const { requests } = await response.json();
    const observed = verifyWorkerTraffic(requests);
    await cloudLog({ check: 'private-cloud-real-traffic', ...observed });
  } finally {
    let shutdownAccepted = false;
    if (origin && live(server.child)) {
      shutdownAccepted = await fetch(`${origin}/__fixture/shutdown`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        redirect: 'error', signal: AbortSignal.timeout(3000),
      }).then(async (response) => { await response.body?.cancel(); return response.ok; }, () => false);
    }
    const { code } = await finish(server, !shutdownAccepted);
    const closed = await listenerClosed(origin);
    await cloudLog({ check: 'fixed-server-shutdown', exit: code, listenerClosed: closed, graceful });
    assert(code === 0 && closed !== false && (!shutdownAccepted || graceful), 'Worker fixture did not shut down cleanly');
  }
}

async function main() {
  const required = ['app-bin', 'server-dir', 'kernel', 'witness', 'log-dir'];
  const { values } = parseArgs({ options: {
    ...Object.fromEntries(required.map((name) => [name, { type: 'string' }])),
    supervised: { type: 'boolean', default: false },
  } });
  assert(required.every((name) => values[name]), `required options: ${required.map((name) => '--' + name).join(' ')}`);
  const options = { ...Object.fromEntries(required.map((name) => [name, resolve(values[name])])),
    supervised: values.supervised };
  await mkdir(options['log-dir'], { recursive: true, mode: 0o700 });
  const consumerLog = await open(join(options['log-dir'], 'consumer.log'), 'wx', 0o600);
  let cloudFile;
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    cloudFile = await open(join(options['log-dir'], 'cloud.log'), 'wx', 0o600);
    const cloudLog = (details) => cloudFile.writeFile(JSON.stringify(details) + '\n');
    await runFixture(options, consumerLog, cloudLog, stop.signal);
    await cloudLog({ check: 'private-attachment-fixture-accepted' });
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    await Promise.all([consumerLog.close(), cloudFile?.close()]);
  }
}

try { await main(); }
catch (error) {
  console.error(String(error?.message ?? 'attachment fixture failed').split('\n')[0]);
  process.exitCode = 1;
}

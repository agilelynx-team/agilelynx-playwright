import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createInterface } from 'node:readline';
import { AgilelynxError, AppClient } from '@agilelynx/playwright';
import { startIssuerRelay } from './loopback-relay.mjs';
import { observeIssuerState, verifyIssuerTraffic } from './observation.mjs';
import { resolveDevIssuerSeedPath } from './seed-path.mjs';

const phases = new Set(['online', 'online-held', 'cached', 'renewal', 'backoff']);
const config = fileURLToPath(new URL('./acceptance.config.ts', import.meta.url));
const shutdown = new AbortController();
const note = (check, values = {}) => console.log(JSON.stringify({ check, ...values }));
const connected = (child) => child.pid !== undefined && child.exitCode === null && child.signalCode === null;

function start(bin, args, options) {
  const child = spawn(bin, args, options);
  const ended = new Promise((resolve) => {
    child.once('error', () => resolve({ code: null, signal: null }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return { child, ended };
}

async function finish(process_, terminate = true) {
  if (!process_) return;
  const { child, ended } = process_;
  if (terminate && connected(child)) child.kill('SIGTERM');
  const result = await Promise.race([ended, delay(8000, null, { ref: false })]);
  if (result) return result;
  if (connected(child)) child.kill('SIGKILL');
  return ended;
}

async function waitFor(description, read, timeout = 10000, signal = shutdown.signal) {
  const deadline = performance.now() + timeout;
  do {
    signal?.throwIfAborted();
    const value = await read();
    if (value) return value;
    await delay(100, undefined, { signal });
  } while (performance.now() < deadline);
  throw Error(`timed out waiting for ${description}`);
}

function signalExists(pid) {
  assert(Number.isSafeInteger(pid) && Math.abs(pid) > 1, 'invalid owned process identity');
  try { return process.kill(pid, 0); }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

async function absent(file) {
  try { await realpath(file); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}

async function listenerClosed(origin) {
  try {
    const reply = await fetch(origin, { signal: AbortSignal.timeout(1500), redirect: 'error' });
    await reply.body?.cancel();
    return false;
  } catch (error) { return error.cause?.code === 'ECONNREFUSED'; }
}

async function call(origin, path, body, signal = shutdown.signal) {
  return fetch(origin + path, {
    redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(4000), ...(signal ? [signal] : [])]),
    ...(body === undefined ? {} : {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }),
  });
}

async function setFault(origin, mode, signal) {
  const reply = await call(origin, '/__fixture/tickets-fault', { mode }, signal);
  assert.equal(reply.status, 200, 'issuer did not accept fault control');
  assert.equal((await reply.json()).mode, mode, 'issuer fault did not match request');
}

function startConsumer(options, env, phase) {
  const consumer = start(options['consumer-node'], [options['playwright-cli'], 'test', '-c', config], {
    cwd: dirname(config), env: { ...env, ISSUER_PHASE: phase },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const observed = { failure: 0, backoff: 0, other: 0 };
  const stream = createInterface({ input: consumer.child.stderr });
  stream.on('line', (line) => {
    if (line.startsWith('[agilelynx] 票据续期失败')) observed.failure++;
    else if (line.startsWith('[agilelynx] 票据续期暂缓')) observed.backoff++;
    else if (line.startsWith('[agilelynx]')) observed.other++;
  });
  return { ...consumer, observed };
}

async function runConsumer(options, env, phase, browserIds, loads, whenLive) {
  const consumer = startConsumer(options, env, phase);
  const abort = () => { if (connected(consumer.child)) consumer.child.kill('SIGTERM'); };
  shutdown.signal.addEventListener('abort', abort, { once: true });
  const expected = {
    failure: phase === 'renewal' ? 1 : 0,
    backoff: phase === 'backoff' ? 1 : 0,
    other: 0,
  };
  const marker = join(env.ISSUER_SIGNALS, phase + '-browser');
  try {
    await waitFor('Playwright browser witness', async () => {
      assert(connected(consumer.child) || consumer.child.exitCode === 0, `Playwright phase ${phase} exited before its browser witness`);
      return !(await absent(marker));
    });
    const pid = Number(await readFile(marker, 'utf8'));
    assert(Number.isSafeInteger(pid) && pid > 1 && !browserIds.has(pid), 'expected a fresh observed browser PID');
    browserIds.add(pid);
    await whenLive?.();
    const result = await Promise.race([consumer.ended, delay(30000, null, { ref: false })]);
    assert.equal(result?.code, 0, `Playwright phase ${phase} did not pass`);
    assert.deepEqual(consumer.observed, expected, 'unexpected displayed Playwright warning categories');
    assert.equal(loads.get(phase), 1, 'expected exactly one synthetic page request for this phase');
    await waitFor('Playwright fixture browser teardown', () => !signalExists(pid), 5000);
    note('real-playwright-phase', { phase, exit: result.code, appBrowserClosed: true, warnings: observedWarnings(expected) });
  } finally {
    shutdown.signal.removeEventListener('abort', abort);
    await finish(consumer);
  }
}

function observedWarnings(expected) {
  if (expected.failure) return 'renewal_failed_cached_ticket';
  if (expected.backoff) return 'renewal_backoff_cached_ticket';
  return 'none';
}

async function exercise(options, issuer, relay, siteOrigin, loads, scratch, app, env, ttl, appReady) {
  const data = join(scratch, 'desktop', 'data');
  await waitFor('private app discovery', async () => {
    assert(connected(app.child), 'private app exited before discovery');
    return !(await absent(join(data, 'api_port'))) && !(await absent(join(data, 'api_token')));
  });
  const port = (await readFile(join(data, 'api_port'), 'utf8')).trim();
  assert(/^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535, 'invalid private app port');
  appReady(`http://127.0.0.1:${port}`);
  const client = await AppClient.connect(data);
  const { apiVersion } = await client.status();
  assert.equal(apiVersion, 2);
  const [profile] = await client.profiles();
  assert(profile?.name === 'Personal TTL' && profile.kernelMajor === 152, 'expected one dedicated M152 Profile');
  assert.equal((await client.profiles()).length, 1);

  const raw = async () => {
    const response = await call(issuer, '/__fixture/state');
    assert.equal(response.status, 200, 'issuer state unavailable');
    return observeIssuerState(await response.json(), { ttl });
  };
  const sample = async () => {
    const state = await raw();
    return { relay: relay.snapshot(), issuer: state.requests, state };
  };
  const zero = { attempted: 0, forwarded: 0, issuer: 0 };
  const initial = await sample();
  assert(initial.state.ticketsFault === 'off' && initial.issuer.activate === 0 && initial.issuer.tickets === 0,
    'expected empty issuer state');
  const browserIds = new Set();
  const consume = (phase, whenLive) => runConsumer(options, {
    ...env, AGILELYNX_APP_DATA_DIR: data, AGILELYNX_ENV: join(scratch, 'personal.env.json'),
    ISSUER_SIGNALS: scratch, ISSUER_TEST_OUTPUT: join(scratch, 'test-results'), ISSUER_HOST_PID: String(app.child.pid),
    ISSUER_KERNEL: options.kernel, ISSUER_WITNESS: options.witness,
  }, phase, browserIds, loads, whenLive);
  await writeFile(join(scratch, 'personal.env.json'), JSON.stringify({
    version: 1, name: 'personal-issuer', kernelMajor: 152, profiles: ['Personal TTL'], baseUrl: siteOrigin,
  }), { mode: 0o600 });

  let first;
  await consume('online', async () => {
    first = await client.license();
    const online = await sample();
    const issuedAt = first.ticketExp - ttl;
    assert(first.source === 'server' && first.generation === '0' && first.mode === 'anonymous' && first.tier === 'free',
      'expected generation-zero anonymous server ticket');
    assert(Number.isSafeInteger(first.ticketExp) && first.renewAfter === issuedAt + Math.floor(ttl / 2) &&
      issuedAt >= initial.state.now && issuedAt <= online.state.now && online.state.now < first.renewAfter,
    'ticket window must match the real issuer clock and requested lifetime');
    assert.deepEqual(online.relay.activate, { attempted: 1, forwarded: 1 });
    assert.equal(online.issuer.activate, 1);
    assert.deepEqual(relay.statuses('activate'), [200]);
    assert.deepEqual(online.relay.tickets, { attempted: 0, forwarded: 0 });
    assert.equal(online.issuer.tickets, 0);
    relay.setOnline(false);
    await writeFile(join(scratch, 'disconnect-applied'), '', { flag: 'wx', mode: 0o600 });
  });
  assert.equal(loads.get('online-held'), 1, 'the running browser must still reach the site while the issuer link is down');
  const beforeCached = await sample();
  await consume('cached');
  const cached = await sample();
  assert(cached.state.now < first.renewAfter, 'cached phase did not finish before renewal');
  verifyIssuerTraffic(beforeCached, cached, zero);
  note('real-ticket-before-renewal', { ttl, inferredIssuedAt: first.ticketExp - ttl, renewAfter: first.renewAfter,
    ticketExp: first.ticketExp, activationRequests: 1, apiVersion, alreadyRunningPageReachable: true, cachedRenewals: 0 });

  await waitFor('wall-clock renewal window', async () => (await raw()).now >= first.renewAfter, ttl * 1000);
  if (options.mode === 'unavailable') {
    await setFault(issuer, 'unavailable');
    relay.setOnline(true);
  }
  const beforeFailure = await sample();
  await consume('renewal');
  const failed = await sample();
  const failedLicense = await client.license();
  const disconnect = options.mode === 'disconnect';
  const failedCounts = { attempted: 1, forwarded: disconnect ? 0 : 1, issuer: disconnect ? 0 : 1 };
  verifyIssuerTraffic(beforeFailure, failed, failedCounts);
  assert.deepEqual(relay.statuses('tickets'), disconnect ? [] : [503]);
  assert(failed.state.now < first.ticketExp && failedLicense.ticketExp === first.ticketExp &&
    failedLicense.source === 'server' && failedLicense.generation === '0' && failedLicense.renewAfter === first.renewAfter &&
    failedLicense.retryAt > first.renewAfter, 'ticket deadline and cache must survive failed renewal');
  note('real-renewal-failure', { mode: options.mode, ...failedCounts, statuses: relay.statuses('tickets'),
    oldTicketRetained: true, retryAt: failedLicense.retryAt });

  relay.setOnline(true);
  if (!disconnect) await setFault(issuer, 'off');
  const beforeBackoff = await sample();
  assert(beforeBackoff.state.now < failedLicense.retryAt, 'renewal backoff already elapsed');
  await consume('backoff');
  const afterBackoff = await sample();
  verifyIssuerTraffic(beforeBackoff, afterBackoff, zero);
  assert(afterBackoff.state.now < first.ticketExp, 'ticket expired before backoff verification');
  note('real-restored-backoff', { requests: zero, heldTicketStillValid: true });

  if (disconnect) {
    await waitFor('natural ticket expiry', async () => (await raw()).now >= first.ticketExp, ttl * 1000);
    const beforeExpiry = await sample();
    await assert.rejects(client.start(profile.id, { headless: true }),
      (error) => error instanceof AgilelynxError && error.code === 'ticket_unavailable' && error.reason === 'registration_required',
      'expired start should require registration');
    const afterExpiry = await sample();
    verifyIssuerTraffic(beforeExpiry, afterExpiry, { attempted: 1, forwarded: 1, issuer: 1 });
    assert.deepEqual(relay.statuses('tickets'), [401]);
    assert((await client.license()).needsRegistration && !(await client.profiles())[0].running,
      'expired start may not publish a running Profile');
    const instances = JSON.parse(await readFile(join(data, 'instances.json'), 'utf8').catch((error) => {
      if (error.code === 'ENOENT') return '[]';
      throw error;
    }));
    assert(Array.isArray(instances) && instances.length === 0, 'expired start left an instance');
    note('real-expiry-rejected', { issuerStatus: 401, appCode: 'ticket_unavailable', reason: 'registration_required', profileRunning: false });
  }
  assert.equal(browserIds.size, 4);
  assert.equal(loads.size, phases.size);
}

async function main(options) {
  const ttl = Number(options.ttl);
  assert(Number.isInteger(ttl) && ttl >= 30 && ttl <= 300, 'use an issuer TTL fitting real browser startup');
  assert(process.platform === 'darwin' && ['disconnect', 'unavailable'].includes(options.mode), 'expected a macOS fixture mode');
  const providedSeed = resolveDevIssuerSeedPath();
  assert(providedSeed && isAbsolute(providedSeed), 'issuer requires an absolute matching dev seed path');
  const env = { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' };
  for (const key of ['AGILELYNX_DEV_ISSUER_SEED_FILE', 'POLYCHROME_TICKET_KEY_FILE', 'AGILELYNX_ENV', 'AGILELYNX_APP_DATA_DIR',
    'AGILELYNX_API_BASE', 'AGILELYNX_TEAM_FIXTURE_ROOT', 'AGILELYNX_TEAM_LOCAL', 'NODE_OPTIONS', 'DEBUG', 'PWDEBUG']) delete env[key];
  const probe = execFileSync(options.kernel, ['--polychrome-probe'], { encoding: 'utf8', timeout: 10000 });
  for (const field of ['brand=agilelynx', 'chrome-major=152', 'kernel-build=0', 'issuer-tier=dev', 'ticket-key-generation=0']) {
    assert(probe.trim().split(/\s+/).includes(field), 'kernel must match Agilelynx M152 dev issuer');
  }
  const scratch = await mkdtemp(join(await realpath(tmpdir()), 'agilelynx-personal-issuer-'));
  let issuer, app, appOrigin, relay, siteOrigin;
  const loads = new Map();
  const site = createServer((incoming, outgoing) => {
    const phase = incoming.url.slice(1);
    if (!phases.has(phase)) return outgoing.writeHead(404).end();
    loads.set(phase, (loads.get(phase) ?? 0) + 1);
    outgoing.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end('<h1>Independent TTL site</h1>');
  });
  const server = start(process.execPath, ['--import', 'tsx', 'scripts/binding-http-fixture.ts', '--dev-issuer', '1',
    '--ticket-ttl-seconds', String(ttl), '--port', '0', '--ttl-ms', '600000'], {
    cwd: options['server-dir'], env: { ...env, AGILELYNX_DEV_ISSUER_SEED_FILE: providedSeed }, stdio: ['ignore','pipe','ignore'],
  });
  let graceful = false;
  createInterface({ input: server.child.stdout }).on('line', (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.fixture_version !== 'dev-issuer-http-v1') return;
    if (event.phase === 'ready' && event.clock_mode === 'wall' && event.ticket_ttl_seconds === ttl &&
      /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(event.origin)) issuer = event.origin;
    if (event.phase === 'closed' && event.reason === 'shutdown') graceful = true;
  });

  try {
    await waitFor('isolated dev issuer', () => {
      assert(connected(server.child), 'issuer exited before its ready event');
      return issuer;
    }, 20000);
    relay = await startIssuerRelay(issuer);
    const ready = once(site, 'listening');
    site.listen(0, '127.0.0.1');
    await ready;
    siteOrigin = `http://127.0.0.1:${site.address().port}`;
    app = start(options['app-bin'], ['serve-fixture', '--fixture-ticket-source', 'server',
      '--kernel', options.kernel, '--profile', 'Personal TTL'], {
      env: { ...env, AGILELYNX_TEAM_LOCAL: '1', AGILELYNX_TEAM_FIXTURE_ROOT: scratch, AGILELYNX_API_BASE: relay.origin },
      stdio: 'ignore', detached: true,
    });
    await exercise(options, issuer, relay, siteOrigin, loads, scratch, app, env, ttl, (ready) => { appOrigin = ready; });
  } finally {
    const appResult = await finish(app);
    let groupEmpty = app?.child.pid === undefined || await waitFor('empty owned app process group',
      () => !signalExists(-app.child.pid), 5000, null).then(() => true, () => false);
    const forcedGroupCleanup = !groupEmpty;
    if (forcedGroupCleanup) {
      try { process.kill(-app.child.pid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
      groupEmpty = await waitFor('empty owned app process group after abort',
        () => !signalExists(-app.child.pid), 5000, null).then(() => true, () => false);
    }
    await relay?.close();
    if (site.listening) await new Promise((resolve) => { site.close(resolve); site.closeAllConnections(); });
    let serverResult;
    try {
      if (issuer && connected(server.child)) {
        if (options.mode === 'unavailable') await setFault(issuer, 'off', null);
        const response = await call(issuer, '/__fixture/shutdown', {}, null);
        await response.body?.cancel();
        assert.equal(response.status, 200, 'issuer rejected shutdown');
        serverResult = await finish(server, false);
      }
    } finally {
      serverResult ??= await finish(server);
      if (groupEmpty) await rm(scratch, { recursive: true, force: true });
    }
    const issuerReleased = issuer !== undefined && await listenerClosed(issuer);
    const appReleased = appOrigin !== undefined && await listenerClosed(appOrigin);
    const relayReleased = relay !== undefined && await listenerClosed(relay.origin);
    const siteReleased = siteOrigin !== undefined && await listenerClosed(siteOrigin);
    note('fixture-cleanup', { appExit: appResult?.code, appReleased, groupEmpty, forcedGroupCleanup, relayReleased, siteReleased,
      issuerExit: serverResult.code, issuerReleased, graceful, scratchRemoved: groupEmpty && await absent(scratch) });
    assert(groupEmpty && !forcedGroupCleanup && (!app || appResult?.code === 0) && (!issuer || serverResult.code === 0 && issuerReleased && graceful),
      'fixture processes did not shut down cleanly');
    if (appOrigin) assert(appReleased && relayReleased && siteReleased, 'fixture listeners remained open');
  }
  shutdown.signal.throwIfAborted();
  note('task10-real-issuer-complete', { mode: options.mode, ttl, clockAdjusted: false, browserStarts: 4 });
}

const names = ['server-dir', 'app-bin', 'kernel', 'witness', 'consumer-node', 'playwright-cli'];
const { values: options } = parseArgs({ options: {
  ...Object.fromEntries(names.map((name) => [name, { type: 'string' }])),
  mode: { type: 'string' }, ttl: { type: 'string', default: '60' },
} });
assert(names.every((name) => options[name] && isAbsolute(options[name])), 'all fixture paths must be absolute');
const interrupt = () => shutdown.abort(Error('issuer verification interrupted'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try { await main(options); }
catch (error) {
  console.error(error.message.split('\n')[0]);
  process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const controlModes = ['revoked', 'claim-stopped', 'discovery-missing', 'context-changed', 'host-stopped'];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export async function scopedCall(host, method, path, status, body, context = host.context) {
  const headers = {
    ...(host.token ? { authorization: 'Bearer ' + host.token } : {}),
    ...(context ? { 'x-agilelynx-context': context } : {}),
    ...(body ? { 'content-type': 'application/json' } : {}),
  };
  const response = await fetch(host.origin + path, { method, headers, signal: AbortSignal.timeout(6000),
    body: typeof body === 'string' ? body : body && JSON.stringify(body) });
  assert.equal(response.status, status, method + ' ' + path.split('/').at(-1));
  if (path.includes('failure-capture')) assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.text();
  return result ? JSON.parse(result) : null;
}

function scoped(host, method, path, status, body, context) {
  return scopedCall(host, method, '/api/v1/workspaces/' + host.workspace + path, status, body, context);
}

export async function preflightApi3(host) {
  assert.deepEqual(await scoped(host, 'GET', '/failure-capture', 200), { version: 1 });
  assert.equal(await scopedCall(host, 'GET', '/api/v1/failure-capture', 404), null);
  assert.equal((await scoped({ ...host, token: undefined }, 'GET', '/failure-capture', 401)).error.code, 'unauthorized');
  assert.equal((await scoped(host, 'GET', '/failure-capture', 403, undefined, '')).error.code, 'local_scope_changed');
  assert.equal((await scoped(host, 'GET', '/failure-capture', 403, undefined, randomUUID())).error.code, 'local_scope_changed');
}

export function observationHosts(host, replacement) {
  return JSON.stringify([host, replacement].filter(Boolean).map(({ name, origin, context, workspace }) => ({
    name, origin, context, workspace,
  })));
}

export async function readObservations(path) {
  const text = await readFile(path, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return text.split('\n').slice(0, -1).map(JSON.parse);
}

async function waitFor(check, message) {
  const deadline = performance.now() + 12_000;
  do {
    const answer = await check();
    if (answer) return answer;
    await delay(50);
  } while (performance.now() < deadline);
  assert.fail(message);
}

const refused = async (origin) => fetch(origin + '/json/version', { signal: AbortSignal.timeout(800) })
  .then(async (response) => { await response.body?.cancel(); return false; }, error => error.cause?.code === 'ECONNREFUSED');
async function assertLiveCdp(origin) {
  const response = await fetch(origin + '/json/version', { signal: AbortSignal.timeout(1500) });
  assert.equal(response.status, 200, 'original CDP must be alive');
  const version = await response.json();
  assert.match(version.Browser, /\/152\.0\.7977\.140$/, 'original CDP must be the pinned M152 version');
  assert.match(version.webSocketDebuggerUrl, /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\//);
}

async function replaceDiscovery(dir, values) {
  for (const [name, value] of values) {
    const path = join(dir, name);
    const temporary = path + '.fixture-tmp';
    await writeFile(temporary, value, { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  }
}

export async function applyControl({ mode, host, replacement, data, path, ownedOrigin, foreignOrigin, stopHost, rememberRestore }) {
  const ready = await waitFor(async () => (await readObservations(path)).find(row => row.type === 'control-ready'),
    'worker did not reach the live browser control point');
  for (const key of ['run', 'profile', 'attemptId']) assert.match(ready[key], uuid);
  const query = '/profiles/' + ready.profile + '/attempts/' + ready.attemptId;
  const original = await scoped(host, 'GET', query, 200);
  assert.equal(original.status, 'started');
  assert.equal(original.result.profileId, ready.profile);
  const { cdpEndpoint, failureCapture, instanceId, claimId } = original.result;
  for (const id of [failureCapture?.usageId, instanceId, claimId]) assert.match(id, uuid);
  assert(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(cdpEndpoint));
  await assertLiveCdp(cdpEndpoint);
  const route = '/runs/' + ready.run + '/failure-capture';
  const launch = (await readObservations(path)).find(row => row.type === 'start');
  assert(launch?.hasUsage && launch.hasLaunch);
  const captureId = ready.captureId;
  assert.match(captureId, uuid);
  const putStage = (status, origin, context) => {
    const id = randomUUID();
    const stageBody = { captureId, usageId: failureCapture.usageId,
      attempt: { caseAttemptId: id, project: 'capture', testId: 'fixture-scope-control',
        retry: 0, workerIndex: 0, parallelIndex: 0, status: 'failed', expectedStatus: 'passed' },
      snapshot: { origins: [{ origin, cookies: [], localStorage: {} }], pages: [], missing: [] } };
    return scoped(host, 'PUT', route + '/stages/' + id, status, stageBody, context);
  };
  const change = { mode, originalUsageProved: true };
  if (mode === 'revoked') {
    assert.equal((await putStage(403, foreignOrigin)).error.code, 'failure_capture_not_authorized');
    assert.equal((await putStage(403, ownedOrigin, randomUUID())).error.code, 'local_scope_changed');
    change.foreignOrigin = 403;
    change.foreignContext = 403;
    await scoped(host, 'PATCH', '/runs/' + ready.run, 204, { projects: [{ project: 'capture', mode: 'fallback' }] });
    const revoked = await scoped(host, 'GET', query, 200);
    assert.equal(revoked.result.cdpEndpoint, cdpEndpoint);
    assert.equal(revoked.result.failureCapture, null);
    assert.equal((await putStage(409, ownedOrigin)).error.code, 'failure_capture_instance_changed');
    change.deniedStage = 409;
    await assertLiveCdp(cdpEndpoint);
    change.browserStayedAlive = true;
  } else if (mode === 'claim-stopped') {
    const stopped = await scoped(host, 'POST', '/profiles/' + ready.profile + '/stop', 202, { instanceId, claimId });
    assert.match(stopped.operationId, uuid);
    await waitFor(async () => {
      const operation = await scoped(host, 'GET', '/operations/' + stopped.operationId, 200);
      if (operation.status === 'pending') return false;
      assert.equal(operation.status, 'succeeded');
      return true;
    }, 'the original claim did not stop');
    await waitFor(() => refused(cdpEndpoint), 'the stopped claim retained CDP');
    assert.equal((await putStage(409, ownedOrigin)).error.code, 'failure_capture_instance_changed');
    const replayBody = JSON.parse(ready.originalStart);
    assert.equal(replayBody.attemptId, ready.attemptId);
    assert.equal(replayBody.failureCapture?.launchId, ready.attemptId);
    assert.equal(replayBody.failureCapture?.captureId, captureId);
    const replay = await scoped(host, 'POST', '/profiles/' + ready.profile + '/start', 409, ready.originalStart);
    assert.equal(replay.error.code, 'team_instance_changed');
    assert(!JSON.stringify(replay).includes('cdpEndpoint') && !JSON.stringify(replay).includes(cdpEndpoint));
    const history = await scoped(host, 'GET', query, 200);
    assert.equal(history.status, 'started');
    assert.equal(history.result.failureCapture, null);
    assert.equal(history.result.profileId, ready.profile);
    assert.equal(history.result.instanceId, instanceId);
    assert.equal(history.result.claimId, claimId);
    assert(await refused(cdpEndpoint));
    assert((await host.scope.profiles()).every(profile => !profile.running));
    Object.assign(change, { deniedStage: 409, originalClaimStopped: true, browserExited: true, replayPost: 409,
      replayError: 'team_instance_changed', replayCdp: false, historicalGet: 200, historicalStarted: true, historicalUsage: null });
  } else if (mode === 'host-stopped') {
    await stopHost();
    await waitFor(() => refused(cdpEndpoint), 'the stopped App retained CDP');
    change.browserExited = true;
  } else {
    const originalFiles = await Promise.all(['api_token', 'api_port'].map(async name => [name, await readFile(join(data, name))]));
    rememberRestore(() => replaceDiscovery(data, originalFiles));
    if (mode === 'discovery-missing') {
      await rename(join(data, 'api_port'), join(data, 'fixture-saved-port'));
      change.discoveryAbsent = true;
    } else {
      assert(replacement && replacement.context !== host.context && replacement.workspace !== host.workspace);
      const newPort = new URL(replacement.origin).port;
      await replaceDiscovery(data, [['api_token', replacement.token], ['api_port', newPort]]);
      change.distinctContextAndWorkspace = true;
    }
    await assertLiveCdp(cdpEndpoint);
    change.originalBrowserWasStillLive = true;
  }
  return change;
}

export function assertScopedTraffic(entries) {
  const sent = entries.filter(row => row.type === 'api3-send');
  assert(sent.length > 0, 'no real package API3 traffic recorded');
  for (const row of sent) {
    if (row.route === 'status' || row.route === 'context') assert.equal(row.method, 'GET');
    else assert(row.host === 'original' && row.scoped, 'package attempted a non-scoped or cross-host operation');
  }
  return sent;
}

export function checkBoundary({ mode, entries, report, resultText, persisted, replacement }) {
  assert.deepEqual([report.stats.expected, report.stats.unexpected, report.stats.flaky], [0, 1, 0]);
  assert(resultText.includes('M3 original authority-change sentinel'));
  const sent = assertScopedTraffic(entries);
  assert.equal(sent.filter(row => row.route === 'profiles/:id/start' && row.method === 'POST').length, 1);
  assert.equal(entries.filter(row => row.type === 'case').length, 1);
  assert.equal(entries.filter(row => row.type === 'start' && row.hasUsage && row.status === 200).length, 1);
  assert(!sent.some(row => /failure-capture\/(stages|bindings)/.test(row.route)));
  assert.equal(persisted.runs.length, 1);
  assert.equal(persisted.usages.length, 1);
  assert.equal(persisted.stages.length, 0);
  if (mode === 'revoked') assert.equal(persisted.usages[0].revoked, 1);
  const foreign = sent.filter(row => row.host === 'replacement');
  if (replacement) assert(entries.some(row => row.type === 'api3-response' && row.host === 'replacement' &&
    row.method === 'GET' && row.route === 'context' && row.status === 200 && row.identityMatched),
  'new real context was never successfully read by the package');
  else assert.equal(foreign.length, 0);
  const reporter = entries.filter(row => row.type === 'reporter');
  assert.equal(reporter.length, 1);
  assert(reporter[0].elapsed < 5000);
  return { starts: 1, stageSends: 0, bindSends: 0, persistedStages: 0, expectedExit: 1,
    reporterMs: Math.round(reporter[0].elapsed), replacementDiscoveryReads: foreign.length };
}

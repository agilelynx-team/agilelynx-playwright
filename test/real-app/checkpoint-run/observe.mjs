import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { appRoute } from './routes.mjs';

const origin = process.env.A5_APP_ORIGIN;
const scope = '/api/v1/workspaces/' + process.env.A5_WORKSPACE;
const fetchApp = globalThis.fetch;
const observe = '/__fixture/checkpoints/v1/workspaces/' + process.env.A5_WORKSPACE;
const note = (value) => appendFileSync(process.env.A5_WIRE, JSON.stringify(value) + '\n', { mode: 0o600 });
const fingerprint = (value) => typeof value === 'string' ? createHash('sha256').update(value).digest('hex') : undefined;
const workingInode = async () => String((await stat(process.env.A5_PROFILE_DIR, { bigint: true })).ino);

async function personalSpawns(headers) {
  const result = await fetchApp(origin + observe + '/starts', { headers, signal: AbortSignal.timeout(3000) });
  assert.equal(result.status, 200, 'native spawn observation');
  return (await result.json()).personalSpawns;
}

// Only observe the owned app. Forward each package request and response as-is.
globalThis.fetch = async (input, init) => {
  if (typeof input !== 'string' || !input.startsWith(origin + '/api/v1/')) return fetchApp(input, init);
  const path = new URL(input).pathname;
  const method = init?.method ?? 'GET';
  const { path: route, unexpected, resource } = appRoute(path, process.env.A5_WORKSPACE);
  const headers = new Headers(init?.headers);
  const scoped = path.startsWith(scope + '/') && headers.get('x-agilelynx-context') === process.env.A5_CONTEXT;
  if (unexpected || (route === '/runs' && method === 'POST')) {
    note({ event: 'unexpected-route', method, resource });
    return fetchApp(input, init);
  }
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  const run = route.match(/^\/runs\/([a-f\d-]+)(\/checkpoint-protection|\/signals)?$/)?.[1];
  const profile = route.match(/^\/profiles\/([a-f\d-]+)\/(?:start|stop)$/)?.[1];
  if (profile && route.endsWith('/start') && method === 'POST') {
    note({ event: 'start-before', scoped, profile, run: body.runId, attempt: body.attemptId,
      index: body.parallelIndex, project: body.project, protection: body.checkpointProtection,
      capture: Object.hasOwn(body, 'failureCapture'), native: scoped ? await personalSpawns(headers) : undefined,
      inode: scoped ? await workingInode() : undefined });
  }
  const response = await fetchApp(input, init);
  const details = { method, scoped, http: response.status };
  if (route === '/api/v1/status') {
    const status = await response.clone().json();
    note({ event: 'version', ...details, api: status.apiVersion, team: !!status.capabilities?.includes('team-workspaces-v1') });
  } else if (route === '/api/v1/context') {
    const context = await response.clone().json();
    note({ event: 'context', ...details,
      matched: context.accountContextId === process.env.A5_CONTEXT && context.personalWorkspaceId === process.env.A5_WORKSPACE });
  } else if (route === '/run-checkpoint-protection' && method === 'GET') {
    const capability = await response.clone().json();
    note({ event: 'capability', ...details, version: capability.version,
      desktop: response.headers.get('x-agilelynx-checkpoint-interaction') !== null });
  } else if (route === '/run-checkpoint-protection' || (run && route.endsWith('/checkpoint-protection'))) {
    const view = await response.clone().json();
    note({ event: 'admission', ...details, run: view.runId ?? run, state: view.status, decision: view.decision,
      error: view.error?.code, selected: method === 'POST' ? body.profiles : undefined,
      generation: view.profiles?.[0]?.generationId, native: scoped ? await personalSpawns(headers) : undefined,
      inode: scoped && view.status === 'ready' ? await workingInode() : undefined });
  } else if (profile && method === 'POST') {
    const result = await response.clone().json();
    if (route.endsWith('/start')) {
      note({ event: 'start-result', ...details, profile, claim: fingerprint(result.claimId), instance: fingerprint(result.instanceId),
        build: result.kernelBuild, cdpReady: result.cdpReady,
        captureUsage: result.failureCapture != null, native: scoped ? await personalSpawns(headers) : undefined });
    } else {
      note({ event: 'stop', ...details, profile, claim: fingerprint(body.claimId), instance: fingerprint(body.instanceId),
        operation: result.operationId });
    }
  } else if (run && method === 'PATCH') {
    note({ event: body.status === undefined ? 'run-metadata' : 'finish', ...details, run, state: body.status });
  } else if (run && method === 'POST' && route.endsWith('/signals')) {
    note({ event: 'signals', ...details, run, states: body.signals?.map((signal) => signal.status) });
  }
  return response;
};

// Pass through the installed package's real requests. Persist only the fields needed for assertions.
import { appendFileSync } from 'node:fs';

const origin = process.env.D3_APP_ORIGIN;
const scope = process.env.D3_WORKSPACE;
const fetchApp = globalThis.fetch;
const note = row => appendFileSync(process.env.D3_WIRE, JSON.stringify(row) + '\n', { mode: 0o600 });
const attempt = ({ testId, project, retry, parallelIndex, workerIndex, status, expectedStatus }) =>
  ({ testId, project, retry, parallelIndex, workerIndex, status, expectedStatus });

globalThis.fetch = async (input, init) => {
  if (typeof input !== 'string' || !input.startsWith(origin + '/api/v1/')) return fetchApp(input, init);
  const started = performance.now();
  const method = init?.method ?? 'GET';
  const url = new URL(input);
  const prefix = scope && `/workspaces/${scope}`;
  const path = url.pathname.slice('/api/v1'.length);
  const scoped = !!prefix && path.startsWith(prefix + '/');
  const route = scoped ? path.slice(prefix.length) : path;
  const context = new Headers(init?.headers).get('x-agilelynx-context');
  const currentContext = scoped ? context === process.env.D3_CONTEXT : context === null;
  const response = await fetchApp(input, init);
  const finished = performance.now();
  const row = { method, http: response.status, scoped, currentContext, started, finished };
  const body = () => JSON.parse(init.body);
  const reply = () => response.clone().json();
  const run = /^\/runs\/([\da-f-]+)(?:\/|$)/.exec(route)?.[1];
  if (route.includes('/failure-capture')) {
    note({ event: 'capture-route', ...row });
  } else if (route === '/status') {
    const status = await reply();
    note({ event: 'status', api: status.apiVersion, team: !!status.capabilities?.includes('team-workspaces-v1'), ...row });
  } else if (route === '/runs' && method === 'POST') {
    note({ event: 'run', run: (await reply()).id, ...row });
  } else if (run && route.endsWith('/signals') && method === 'POST') {
    note({ event: 'signals', run, signals: body().signals.map(value => ({ seq: value.seq, ...attempt(value) })), ...row });
  } else if (run && method === 'PATCH') {
    note({ event: 'patch', run, status: body().status, ...row });
  } else if (route === '/raw-trace-sources') {
    note({ event: 'probe', version: response.ok ? (await reply()).version : null,
      noStore: response.headers.get('cache-control') === 'no-store', ...row });
  } else if (run && route.includes('/raw-trace-sources/') && method === 'PUT') {
    const declaration = body();
    const result = await reply();
    note({ event: 'register', run, seq: Number(route.split('/').at(-1)), replySeq: result.signalSeq,
      code: result.error?.code, query: url.search !== '', noStore: response.headers.get('cache-control') === 'no-store',
      declaration: { ...attempt(declaration), producer: declaration.producer, playwrightVersion: declaration.playwrightVersion,
        bytes: declaration.bytes, sha256: declaration.sha256 }, keys: Object.keys(declaration).sort(), ...row });
  } else if (route.endsWith('/start') && method === 'POST') {
    const request = body();
    const result = await reply();
    const local = result.cdpEndpoint && new URL(result.cdpEndpoint);
    note({ event: 'start', run: request.runId, workerIndex: Number(process.env.TEST_WORKER_INDEX),
      capture: Object.hasOwn(request, 'failureCapture') || result.failureCapture != null,
      build: result.kernelBuild, chromium: result.chromiumVersion, cdpReady: result.cdpReady,
      cdpPort: local && local.hostname === '127.0.0.1' ? Number(local.port) : null, code: result.error?.code, ...row });
  } else if (route.endsWith('/stop') && method === 'POST') {
    note({ event: 'stop', workerIndex: Number(process.env.TEST_WORKER_INDEX), ...row });
  }
  return response;
};

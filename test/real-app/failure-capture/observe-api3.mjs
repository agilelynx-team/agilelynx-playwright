import { appendFileSync, readFileSync } from 'node:fs';

const configured = JSON.parse(process.env.M3_API3_HOSTS);
const hosts = new Map(configured.map(({ origin, ...host }) => [origin, host]));
const fetchApp = globalThis.fetch;
const note = (event) => appendFileSync(process.env.M3_OBSERVATIONS, JSON.stringify(event) + '\n', { mode: 0o600 });

// Classify attempts before sending. Failed requests still appear in the trace.
globalThis.fetch = async (input, init) => {
  if (typeof input !== 'string' || !input.includes('/api/v1/')) return fetchApp(input, init);
  const url = new URL(input);
  const host = hosts.get(url.origin);
  const method = init?.method ?? 'GET';
  if (!host) {
    note({ type: 'api3-send', host: 'outside-fixture', route: 'unknown', method, scoped: false });
    throw new Error('API request left the owned fixture');
  }
  const prefix = '/api/v1/workspaces/' + host.workspace;
  const headers = new Headers(init?.headers);
  const scoped = url.pathname.startsWith(prefix + '/') && !url.pathname.startsWith(prefix + '/groups/') &&
    headers.get('x-agilelynx-context') === host.context;
  const route = url.pathname.replace(/^\/api\/v1(?:\/workspaces\/[^/]+(?:\/groups\/[^/]+)?)?\//, '')
    .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, ':id');
  const sentAt = performance.now();
  note({ type: 'api3-send', host: host.name, route, method, scoped });
  const file = url.pathname.match(/\/runs\/([a-f\d-]+)\/failure-capture\/file-sources\/(\d+)\/(trace|screenshot)$/);
  const bind = url.pathname.match(/\/runs\/([a-f\d-]+)\/failure-capture\/bindings\/(\d+)$/);
  const runStatus = method === 'PATCH' && route === 'runs/:id' && typeof init.body === 'string' ? JSON.parse(init.body).status : undefined;
  const declaration = file && typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  if (file) {
    let cdpClosed;
    if (process.env.M3_CHECK_FILE_STOP === '1') {
      const previous = readFileSync(process.env.M3_OBSERVATIONS, 'utf8').split('\n').slice(0, -1).map(JSON.parse);
      const original = previous.find(row => row.type === 'bound-source' && row.run === file[1] && row.seq === Number(file[2]));
      const start = previous.find(row => row.type === 'start' && row.worker === original?.worker);
      if (/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(start?.endpoint)) {
        cdpClosed = await fetchApp(start.endpoint + '/json/version', { signal: AbortSignal.timeout(250) })
          .then(async response => { await response.body?.cancel(); return false; }, error => error.cause?.code === 'ECONNREFUSED');
      }
    }
    note({ type: 'file-source-send', run: file[1], seq: Number(file[2]), kind: file[3], declaration,
      bodyKeys: Object.keys(declaration ?? {}).sort(), method, scoped, mediaType: headers.get('content-type'), cdpClosed });
    if (process.env.M3_SAMPLE_TIMING) note({ type: 'sample-timing', event: 'file-source-send',
      at: process.hrtime.bigint().toString(), pid: process.pid, seq: Number(file[2]), kind: file[3] });
  }
  const response = await fetchApp(input, init);
  const responseHeadersMs = performance.now() - sentAt;
  let identityMatched;
  if (route === 'context' && response.ok) {
    const identity = await response.clone().json();
    identityMatched = identity.accountId === null && identity.accountContextId === host.context &&
      identity.personalWorkspaceId === host.workspace;
  }
  note({ type: 'api3-response', host: host.name, route, method, scoped, status: response.status,
    responseHeadersMs, identityMatched });
  if (bind && response.status === 200) note({ type: 'bound-source', run: bind[1], seq: Number(bind[2]),
    worker: JSON.parse(init.body).attempt.workerIndex, stageId: (await response.clone().json()).stageId });
  if (runStatus && response.status === 204) note({ type: 'run-terminal', status: runStatus });
  if (file) {
    const result = await response.clone().json();
    note({ type: 'file-source-reply', run: file[1], seq: Number(file[2]), kind: file[3], status: response.status,
      acceptedSeq: result.signalSeq, acceptedKind: result.kind, error: result.error?.code });
  }
  return response;
};

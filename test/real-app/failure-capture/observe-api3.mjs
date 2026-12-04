import { appendFileSync } from 'node:fs';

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
  return response;
};

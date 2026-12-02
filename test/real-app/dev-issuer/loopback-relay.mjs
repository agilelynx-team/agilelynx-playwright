import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { issuerRoutes } from './observation.mjs';

const loopback = '127.0.0.1';
const hopByHop = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

function endToEnd(headers) {
  const result = { ...headers };
  const connection = String(result.connection ?? '').split(',').map((name) => name.trim().toLowerCase());
  for (const name of [...hopByHop, ...connection]) delete result[name];
  return result;
}

export async function startIssuerRelay(origin) {
  const port = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(origin)?.[1];
  assert(port && Number(port) <= 65535 && Number(port) !== 80, 'expected an exact IPv4 loopback origin');
  const target = new URL(origin);
  const counting = new Map(Object.entries(issuerRoutes).map(([name, route]) => [route, name]));
  const counts = Object.fromEntries(Object.keys(issuerRoutes).map((name) => [name, { attempted: 0, forwarded: 0 }]));
  const responseStatuses = Object.fromEntries(Object.keys(issuerRoutes).map((name) => [name, []]));
  const sockets = new Set();
  let online = true;
  let relayAuthority;

  const server = createServer((incoming, outgoing) => {
    let path;
    try { path = new URL(incoming.url, origin); }
    catch { outgoing.writeHead(400).end(); return; }
    if (incoming.headers.host !== relayAuthority || path.origin !== origin || !path.pathname.startsWith('/v1/')) {
      incoming.resume();
      outgoing.writeHead(404).end();
      return;
    }
    const operation = counting.get(`${incoming.method} ${path.pathname}`);
    if (operation) counts[operation].attempted++;
    if (!online) {
      incoming.socket.destroy();
      return;
    }

    const upstream = request({
      hostname: loopback, port, path: path.pathname + path.search,
      method: incoming.method, headers: { ...endToEnd(incoming.headers), host: target.host }, agent: false,
    }, (response) => {
      if (operation) responseStatuses[operation].push(response.statusCode);
      response.once('error', () => outgoing.destroy());
      if (outgoing.destroyed) {
        response.destroy();
        return;
      }
      outgoing.writeHead(response.statusCode, endToEnd(response.headers));
      response.pipe(outgoing);
    });
    if (operation) counts[operation].forwarded++;
    upstream.once('error', () => outgoing.destroy());
    incoming.once('error', () => upstream.destroy());
    outgoing.once('close', () => { if (!outgoing.writableFinished) upstream.destroy(); });
    incoming.pipe(upstream);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  const ready = once(server, 'listening');
  server.listen(0, loopback);
  await ready;
  relayAuthority = `${loopback}:${server.address().port}`;

  function setOnline(enabled) {
    online = enabled;
    if (!enabled) for (const socket of sockets) socket.destroy();
  }

  return {
    origin: `http://${relayAuthority}`,
    setOnline,
    snapshot: () => structuredClone(counts),
    statuses: (operation) => [...responseStatuses[operation]],
    close() {
      setOnline(false);
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

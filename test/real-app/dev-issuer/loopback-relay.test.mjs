import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { startIssuerRelay } from './loopback-relay.mjs';

async function upstream(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}`;
}

const call = (origin, path = '/v1/tickets', options = {}) => fetch(origin + path, {
  method: 'POST', body: '{}', signal: AbortSignal.timeout(3000), ...options,
});
const counters = (attempted, forwarded) => ({
  activate: { attempted: 0, forwarded: 0 }, tickets: { attempted, forwarded },
});

test('relay preserves the native upstream authority and separates attempted from forwarded renewal', async (t) => {
  const seen = [];
  const origin = await upstream(t, (request, response) => {
    seen.push({ host: request.headers.host, path: request.url });
    request.resume();
    response.setHeader('cache-control', 'no-store');
    response.writeHead(409).end('fixed');
  });
  const relay = await startIssuerRelay(origin);
  t.after(relay.close);

  const online = await call(relay.origin);
  assert.equal(online.status, 409);
  assert.equal(online.headers.get('cache-control'), 'no-store');
  assert.equal(await online.text(), 'fixed');
  assert.deepEqual(relay.snapshot(), counters(1, 1));
  assert.deepEqual(relay.statuses('tickets'), [409]);

  relay.setOnline(false);
  await assert.rejects(call(relay.origin));
  assert.deepEqual(relay.snapshot(), counters(2, 1));
  assert.deepEqual(relay.statuses('tickets'), [409]);

  relay.setOnline(true);
  const recovered = await call(relay.origin);
  assert.equal(recovered.status, 409);
  await recovered.body.cancel();
  assert.deepEqual(relay.snapshot(), counters(3, 2));
  assert.deepEqual(relay.statuses('tickets'), [409, 409]);
  assert.deepEqual(seen, Array(2).fill({ host: new URL(origin).host, path: '/v1/tickets' }));
});

test('dropping an in-flight reply closes its upstream connection and direct controls stay available', async (t) => {
  let reached;
  let closed;
  const entered = new Promise((resolve) => { reached = resolve; });
  const clientClosed = new Promise((resolve) => { closed = resolve; });
  const origin = await upstream(t, (request, response) => {
    request.resume();
    if (request.url === '/v1/tickets') {
      response.once('close', closed);
      reached();
    } else {
      response.end('still up');
    }
  });
  const relay = await startIssuerRelay(origin);
  t.after(relay.close);

  const pending = assert.rejects(call(relay.origin));
  await entered;
  relay.setOnline(false);
  await pending;
  await Promise.race([clientClosed, new Promise((_, reject) => {
    setTimeout(() => reject(Error('upstream remained open')), 1500).unref();
  })]);
  assert.deepEqual(relay.snapshot(), counters(1, 1));

  relay.setOnline(true);
  const viaRelay = await call(relay.origin, '/__fixture/state');
  assert.equal(viaRelay.status, 404);
  await viaRelay.body.cancel();
  const direct = await fetch(origin + '/__fixture/state', { signal: AbortSignal.timeout(1000) });
  assert.equal(await direct.text(), 'still up');
});

test('relay rejects an upstream origin outside the exact IPv4 loopback fixture form', async () => {
  for (const origin of ['https://127.0.0.1:9000', 'http://localhost:9000', 'http://127.0.0.1:9000/',
    'http://127.0.0.1:9000/path', 'http://127.0.0.1:65536', 'http://127.0.0.1:80', 'http://user@127.0.0.1:9000']) {
    await assert.rejects(async () => {
      const unexpectedRelay = await startIssuerRelay(origin);
      await unexpectedRelay.close();
    }, /loopback origin/);
  }
});

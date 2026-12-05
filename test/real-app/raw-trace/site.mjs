import { once } from 'node:events';
import { createServer } from 'node:http';

export const syntheticAuthorization = 'Bearer raw-trace-p0-fixture-only';

export function createFixtureSite() {
  const requests = { page: 0, authorizedDetails: 0, crossAsset: 0, rejected: 0 };
  const asset = createServer((request, response) => {
    if (request.url !== '/badge' || request.method !== 'GET' || request.headers.authorization ||
        request.headers.origin !== origin) {
      requests.rejected++;
      response.writeHead(400).end();
      return;
    }
    requests.crossAsset++;
    response.writeHead(200, { 'access-control-allow-origin': origin, 'content-type': 'application/json' })
      .end(JSON.stringify({ badge: 'Partner badge' }));
  });
  let origin;
  let assetOrigin;
  const main = createServer((request, response) => {
    if (request.url === '/details' && request.method === 'GET' &&
        request.headers.authorization === syntheticAuthorization) {
      requests.authorizedDetails++;
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        .end(JSON.stringify({ receipt: 'Order details: verified' }));
    } else if (request.url === '/' && request.method === 'GET' && !request.headers.authorization) {
      requests.page++;
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(`
<!doctype html><title>Synthetic order</title>
<button id="details">Load details</button><button id="finalize" disabled>Finalize</button>
<p id="state" role="status">Waiting for details</p>
<script>
const state = document.querySelector('#state');
const finalize = document.querySelector('#finalize');
document.querySelector('#details').onclick = async () => {
  const responses = await Promise.all([
    fetch('/details', { headers: { authorization: ${JSON.stringify(syntheticAuthorization)} } }),
    fetch(${JSON.stringify(assetOrigin + '/badge')}),
  ]);
  const [{ receipt }, { badge }] = await Promise.all(responses.map(response => response.json()));
  state.textContent = receipt + ' / ' + badge;
  finalize.disabled = false;
};
finalize.onclick = () => { state.textContent = 'Order finalized'; };
</script>`);
    } else {
      if (request.headers.authorization || request.url !== '/favicon.ico') requests.rejected++;
      response.writeHead(404).end();
    }
  });

  return {
    requests,
    async start() {
      for (const server of [main, asset]) {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
      }
      origin = 'http://127.0.0.1:' + main.address().port;
      assetOrigin = 'http://127.0.0.1:' + asset.address().port;
      return { origin, assetOrigin };
    },
    async close() {
      await Promise.all([main, asset].map(server => new Promise(done => {
        server.close(() => done());
        server.closeAllConnections();
      })));
    },
  };
}

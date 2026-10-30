// Contract of the test/cdp-browser.ts harness: once startCdpBrowser() returns, the very first
// operations the specs do against a fresh browser work (cli.spec's addCookies, layers.spec's
// newPage + goto). Each repetition spawns a new browser, so this exercises startup, unlike
// --repeat-each on a spec whose browser lives in beforeAll.
// Stress locally: CDP_STRESS=50 npx playwright test test/e2e/cdp-browser.spec.ts
import { test, expect, chromium } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startCdpBrowser } from '../cdp-browser.js';

const RUNS = Number(process.env['CDP_STRESS'] ?? 2);

let server: Server;
let origin: string;

test.beforeAll(async () => {
  server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<title>ok</title>ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  if (server) await new Promise((r) => server.close(r));
});

for (let i = 0; i < RUNS; i++) {
  test(`fresh browser is ready for its first operations #${i}`, async () => {
    const cdp = await startCdpBrowser();
    const browser = await chromium.connectOverCDP(cdp.endpoint);
    try {
      const ctx = browser.contexts()[0]!;
      expect(ctx.pages().map((p) => p.url())).toEqual(['about:blank']);
      await ctx.addCookies([{ name: 'sid', value: 'v', url: 'http://localhost:1/' }]);
      const page = await ctx.newPage();
      await page.goto(origin); // raw goto: no ERR_ABORTED retry here
      expect(await page.title()).toBe('ok');
    } finally {
      await browser.close().catch(() => {});
      await cdp.close();
    }
  });
}

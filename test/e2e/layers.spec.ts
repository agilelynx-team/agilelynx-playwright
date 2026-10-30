import { test, expect, chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { applyContextLayer, installPageReplay, wrapGoto } from '../../src/layers.js';
import type { EnvSpec } from '../../src/env-spec.js';
import { startCdpBrowser, type CdpBrowser } from '../cdp-browser.js';

const base: EnvSpec = { version: 1, name: 't', kernelMajor: 1, profiles: ['p'] };

let server: Server;
let origin: string;
let cdp: CdpBrowser;
let browser: Browser;
let ctx: BrowserContext;

test.beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/headers') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(req.headers));
    } else if (req.url === '/popup') {
      res.setHeader('content-type', 'text/html');
      res.end('<a id="l" href="/target" target="_blank">go</a>');
    } else {
      res.setHeader('content-type', 'text/html');
      res.end(`<title>${req.url}</title>ok`);
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cdp = await startCdpBrowser();
  browser = await chromium.connectOverCDP(cdp.endpoint);
  ctx = browser.contexts()[0]!;
});

test.afterAll(async () => {
  await browser?.close().catch(() => {});
  await cdp?.close();
  if (server) await new Promise((r) => server.close(r));
});

async function fresh(spec: EnvSpec) {
  const replay = installPageReplay(ctx, spec);
  const page = await ctx.newPage();
  await replay(page);
  return { page, replay };
}

test.afterEach(async () => {
  ctx.removeAllListeners('page');
  await ctx.setOffline(false);
  await ctx.setExtraHTTPHeaders({});
  for (const p of ctx.pages().slice(1)) await p.close().catch(() => {});
});

test('viewport and media applied to new page', async () => {
  const { page } = await fresh({ ...base, viewport: { width: 640, height: 480 }, colorScheme: 'dark', reducedMotion: 'reduce' });
  expect(page.viewportSize()).toEqual({ width: 640, height: 480 });
  await page.goto(origin);
  expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([640, 480]);
  expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
});

test('popup from target=_blank gets the page layer', async () => {
  const spec: EnvSpec = { ...base, viewport: { width: 500, height: 400 }, colorScheme: 'dark' };
  const { page, replay } = await fresh(spec);
  await page.goto(`${origin}/popup`);
  const [popup] = await Promise.all([ctx.waitForEvent('page'), page.click('#l')]);
  await replay(popup);
  await popup.waitForLoadState();
  expect(popup.viewportSize()).toEqual({ width: 500, height: 400 });
  expect(await popup.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
});

test('replay runs once per page', async () => {
  let sessions = 0;
  const orig = ctx.newCDPSession.bind(ctx);
  ctx.newCDPSession = ((p: Page) => { sessions++; return orig(p); }) as typeof ctx.newCDPSession;
  try {
    const { page, replay } = await fresh({ ...base, timezoneId: 'Asia/Tokyo', locale: 'ja-JP' });
    await Promise.all([replay(page), replay(page), replay(page)]);
    await replay(page);
    expect(sessions).toBe(1);
    const page2 = await ctx.newPage();
    await replay(page2);
    await replay(page2);
    expect(sessions).toBe(2);
  } finally {
    ctx.newCDPSession = orig;
  }
});

test('popup from target=_blank is replayed exactly once (Review Focus 3)', async () => {
  // locale + geolocation make replay open a CDP session, so counting sessions per page counts replays.
  const opened: Page[] = [];
  const orig = ctx.newCDPSession.bind(ctx);
  ctx.newCDPSession = ((p: Page) => { opened.push(p); return orig(p); }) as typeof ctx.newCDPSession;
  try {
    const spec: EnvSpec = { ...base, viewport: { width: 500, height: 400 }, locale: 'ja-JP', geolocation: { latitude: 35.68, longitude: 139.69 } };
    const { page, replay } = await fresh(spec);
    await page.goto(`${origin}/popup`);
    // The context 'page' listener starts the popup's replay; the fixture-style awaits must join it.
    const [popup] = await Promise.all([ctx.waitForEvent('page'), page.click('#l')]);
    await Promise.all([replay(popup), replay(popup)]);
    await popup.waitForLoadState();
    await replay(popup);
    expect(opened.filter((p) => p === popup)).toHaveLength(1);
    expect(opened.filter((p) => p === page)).toHaveLength(1);
    expect(popup.viewportSize()).toEqual({ width: 500, height: 400 });
    expect(await popup.evaluate(() => Intl.DateTimeFormat().resolvedOptions().locale)).toBe('ja-JP');
  } finally {
    ctx.newCDPSession = orig;
  }
});

test('geolocation override visible to navigator.geolocation', async () => {
  const spec: EnvSpec = { ...base, baseUrl: origin, permissions: ['geolocation'], geolocation: { latitude: 35.68, longitude: 139.69, accuracy: 10 } };
  await applyContextLayer(ctx, spec);
  const { page } = await fresh(spec);
  await page.goto(origin);
  const pos = await page.evaluate(() => new Promise<[number, number]>((res, rej) =>
    navigator.geolocation.getCurrentPosition((p) => res([p.coords.latitude, p.coords.longitude]), (e) => rej(new Error(e.message)))));
  expect(pos[0]).toBeCloseTo(35.68);
  expect(pos[1]).toBeCloseTo(139.69);
});

test('relative goto uses baseUrl, absolute untouched', async () => {
  const page = await ctx.newPage();
  wrapGoto(page, origin);
  await page.goto('/rel');
  expect(page.url()).toBe(`${origin}/rel`);
  await page.goto(`${origin}/abs`);
  expect(page.url()).toBe(`${origin}/abs`);
  const other = await ctx.newPage();
  wrapGoto(other, undefined);
  await expect(other.goto('/x')).rejects.toThrow();
  await other.goto('about:blank');
  expect(other.url()).toBe('about:blank');
});

test('offline and headers applied at context level', async () => {
  await applyContextLayer(ctx, { ...base, extraHttpHeaders: { 'x-agilelynx': 'yes' } });
  const page = await ctx.newPage();
  await page.goto(`${origin}/headers`);
  expect(JSON.parse(await page.innerText('body'))['x-agilelynx']).toBe('yes');
  await applyContextLayer(ctx, { ...base, offline: true });
  await expect(page.goto(`${origin}/headers`)).rejects.toThrow();
});

import { chromium } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { main, mergeOrigins } from '../../src/cli.js';
import { startCdpBrowser, type CdpBrowser } from '../cdp-browser.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

const SECRET_NAME = 'sessionid_cookie_name';
const SECRET_VALUE = 'cookie-value-91c4d2';

let cdp: CdpBrowser;
let major: number;
let fake: FakeApp;
let work: string;
let specPath: string;
const savedEnv = process.env['AGILELYNX_APP_DATA_DIR'];

function run(argv: string[], stdin = new PassThrough()) {
  let out = '';
  let err = '';
  const done = main(argv, {
    stdin,
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
  });
  return { done, stdin, out: () => out, err: () => err };
}

async function seedBrowser(): Promise<void> {
  const browser = await chromium.connectOverCDP(cdp.endpoint);
  const ctx = browser.contexts()[0]!;
  await ctx.addCookies([{ name: SECRET_NAME, value: SECRET_VALUE, url: 'http://localhost:1/' }]);
  await browser.close();
}

const LS_KEY = 'ls_marker_key_7d1e';
const LS_VALUE = 'ls-marker-value-3a9f';

/** Write localStorage on `origin` from a temporary page (requests answered locally), then close it. */
/** Origins a test wrote storage to; afterEach wipes them so every test starts from the same browser. */
const seeded = new Set<string>();

async function seedLocalStorage(origin: string, key: string, value: string): Promise<void> {
  seeded.add(origin);
  const browser = await chromium.connectOverCDP(cdp.endpoint);
  const ctx = browser.contexts()[0]!;
  const page = await ctx.newPage();
  await page.route('**/*', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto(`${origin}/`);
  await page.evaluate(([k, v]) => localStorage.setItem(k!, v!), [key, value]);
  await page.close();
  expect(ctx.pages().map((p) => p.url())).not.toContainEqual(expect.stringContaining(origin));
  await browser.close();
}

/** Clear every kind of storage (service workers included) of the seeded origins. */
async function wipeSeeded(): Promise<void> {
  if (seeded.size === 0) return;
  const browser = await chromium.connectOverCDP(cdp.endpoint);
  try {
    const ctx = browser.contexts()[0]!;
    const page = await ctx.newPage();
    const session = await ctx.newCDPSession(page);
    for (const origin of seeded) {
      await session.send('Storage.clearDataForOrigin', {
        origin,
        storageTypes: 'local_storage,session_storage,indexeddb,cache_storage,service_workers',
      });
    }
    await page.close();
  } finally {
    seeded.clear();
    await browser.close();
  }
}

function writeSpec(extra: Record<string, unknown> = {}): string {
  const path = join(work, `env-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(path, JSON.stringify({ version: 1, name: 'cli', kernelMajor: major, profiles: ['qa-a'], ...extra }));
  return path;
}

beforeAll(async () => {
  cdp = await startCdpBrowser();
  const probe = await chromium.connectOverCDP(cdp.endpoint);
  major = Number(probe.version().split('.')[0]);
  await probe.close();
  await seedBrowser();
  work = mkdtempSync(join(tmpdir(), 'agilelynx-cli-'));
}, 60_000);

afterAll(async () => {
  // beforeAll may have failed early (e.g. no browser installed): clean up only what exists.
  await cdp?.close();
  if (work) rmSync(work, { recursive: true, force: true });
  if (savedEnv === undefined) delete process.env['AGILELYNX_APP_DATA_DIR'];
  else process.env['AGILELYNX_APP_DATA_DIR'] = savedEnv;
});

beforeEach(async () => {
  fake = await startFakeApp({
    profiles: [{ id: 'p-a', name: 'qa-a', kernelMajor: major, running: false, hasBaseline: false }],
    kernels: [{ major, build: 5, chromiumVersion: `${major}.0.0.1`, supportEnds: null, source: 'manifest' }],
  });
  fake.setCdpEndpoint(cdp.endpoint);
  process.env['AGILELYNX_APP_DATA_DIR'] = fake.dir;
  specPath = join(work, 'env.json');
  writeFileSync(specPath, JSON.stringify({ version: 1, name: 'cli', kernelMajor: major, profiles: ['qa-a'] }));
});
afterEach(async () => {
  await fake?.close();
  await wipeSeeded();
});

const calls = () => fake.requests.filter((r) => r.path !== '/status').map((r) => `${r.method} ${r.path}`);

describe('agilelynx baseline save', () => {
  it('reuses a live endpoint even when the diagnostic snapshot rejects new starts', async () => {
    fake.respond('GET', '/profile-access', 200, {
      schemaVersion: 1, scope: 'device_local_library', generation: 1, selectionRevision: 1,
      state: 'authorized', limit: { kind: 'limited', value: 1 }, used: 2, reserved: 0,
      canCreate: false, selectedProfileIds: ['p-b'],
      profiles: [{ id: 'p-a', selected: false, canStart: false, reason: 'profile_locked', occupied: true }],
    });
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done).toBe(0);
    expect(fake.baselines.has('p-a')).toBe(true);
    expect(fake.requests.filter((q) => q.method === 'POST' && q.path.endsWith('/start'))).toHaveLength(1);
  });

  it('save --no-wait puts storageState and stops', async () => {
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done).toBe(0);
    expect(calls()).toEqual([
      'GET /profiles',
      'POST /profiles/p-a/start',
      'PUT /profiles/p-a/baseline',
      'POST /profiles/p-a/stop',
    ]);
    const start = fake.requests.find((q) => q.path.endsWith('/start'))!;
    expect((start.body as { headless: boolean }).headless).toBe(false);
    const saved = fake.baselines.get('p-a')!.storageState;
    expect(saved.cookies).toEqual([expect.objectContaining({ name: SECRET_NAME, value: SECRET_VALUE })]);
    expect(r.out()).toContain('已保存基线：0 个站点，1 个 cookie');
  });

  it('save --no-wait captures localStorage of the baseUrl origin with no page open', async () => {
    const origin = 'http://base-origin.localhost:4173';
    await seedLocalStorage(origin, LS_KEY, LS_VALUE);
    const spec = writeSpec({ baseUrl: `${origin}/app` });
    const r = run(['baseline', 'save', '--env', spec, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done, r.err()).toBe(0);
    const saved = fake.baselines.get('p-a')!.storageState;
    const entry = saved.origins.find((o) => o.origin === origin);
    expect(entry?.localStorage).toContainEqual({ name: LS_KEY, value: LS_VALUE });
    expect(r.out()).toContain(`已保存基线：${saved.origins.length} 个站点，1 个 cookie`);
    expect(saved.origins.length).toBeGreaterThanOrEqual(1);
  });

  it('save --no-wait probes the origins of cookie domains (http when not secure)', async () => {
    // The seeded cookie is on localhost (not secure): http://localhost is probed.
    await seedLocalStorage('http://localhost', 'cookie_site_key', 'cookie-site-value');
    const spec = writeSpec(); // no baseUrl: only the cookie can bring http://localhost in
    const r = run(['baseline', 'save', '--env', spec, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done, r.err()).toBe(0);
    const saved = fake.baselines.get('p-a')!.storageState;
    const entry = saved.origins.find((o) => o.origin === 'http://localhost');
    expect(entry?.localStorage).toContainEqual({ name: 'cookie_site_key', value: 'cookie-site-value' });
  });

  it('save output never shows localStorage keys or values', async () => {
    const origin = 'http://quiet-origin.localhost:4174';
    await seedLocalStorage(origin, LS_KEY, LS_VALUE);
    const spec = writeSpec({ baseUrl: origin });
    const r = run(['baseline', 'save', '--env', spec, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done, r.err()).toBe(0);
    expect(JSON.stringify(fake.baselines.get('p-a'))).toContain(LS_VALUE);
    const all = r.out() + r.err();
    expect(all).not.toContain(LS_KEY);
    expect(all).not.toContain(LS_VALUE);
    expect(all).toMatch(/已保存基线：\d+ 个站点，1 个 cookie/);
  });

  it('save --no-wait probe never runs a service worker registered on a probed origin', { timeout: 30_000 }, async () => {
    let hits = 0;
    const SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).pathname === '/sw-hit') return;
  e.waitUntil(fetch('/sw-hit', { cache: 'no-store' }).catch(() => {}));
  e.respondWith(new Response('<!doctype html><p>from sw</p>', { headers: { 'content-type': 'text/html' } }));
});`;
    const server: Server = createServer((req, res) => {
      if (req.url === '/sw-hit') hits++;
      if (req.url === '/sw.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(SW);
      res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><p>site</p>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    seeded.add(origin);
    try {
      const browser = await chromium.connectOverCDP(cdp.endpoint);
      const ctx = browser.contexts()[0]!;
      const page = await ctx.newPage();
      await page.goto(`${origin}/`);
      await page.evaluate(async ([k, v]) => {
        await navigator.serviceWorker.register('/sw.js');
        await navigator.serviceWorker.ready;
        localStorage.setItem(k!, v!);
      }, [LS_KEY, LS_VALUE]);
      // Sanity: the worker does intercept navigations of this origin.
      await page.reload();
      await expect.poll(() => hits).toBeGreaterThan(0);
      await page.close();
      await browser.close();
      hits = 0;

      const r = run(['baseline', 'save', '--env', writeSpec({ baseUrl: origin }), '--profile', 'qa-a', '--no-wait']);
      expect(await r.done, r.err()).toBe(0);
      const saved = fake.baselines.get('p-a')!.storageState;
      expect(saved.origins.find((o) => o.origin === origin)?.localStorage).toContainEqual({ name: LS_KEY, value: LS_VALUE });
      await new Promise((res) => setTimeout(res, 300));
      expect(hits).toBe(0);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(() => r(undefined)));
    }
  });

  it('save waits for enter', async () => {
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a']);
    await expect.poll(() => r.out(), { timeout: 20_000 }).toContain('然后按回车');
    expect(calls()).not.toContain('PUT /profiles/p-a/baseline');
    r.stdin.write('\n');
    expect(await r.done).toBe(0);
    expect(calls().slice(-2)).toEqual(['PUT /profiles/p-a/baseline', 'POST /profiles/p-a/stop']);
  });

  it('save output has counts but no cookie values', async () => {
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    await r.done;
    const all = r.out() + r.err();
    expect(all).not.toContain(SECRET_NAME);
    expect(all).not.toContain(SECRET_VALUE);
    expect(all).not.toContain(fake.token);
  });

  it('cdpReady:false stops and starts once more, like a worker session', async () => {
    fake.respond('POST', '/profiles/:id/start', 200,
      { cdpReady: false, kernelBuild: 5, chromiumVersion: '152.0.7977.140', warnings: [] }, { times: 1 });
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done, r.err()).toBe(0);
    expect(calls()).toEqual([
      'GET /profiles',
      'POST /profiles/p-a/start',
      'POST /profiles/p-a/stop',
      'POST /profiles/p-a/start',
      'PUT /profiles/p-a/baseline',
      'POST /profiles/p-a/stop',
    ]);
  });

  it('cdpReady:false twice fails and leaves the profile stopped', async () => {
    fake.respond('POST', '/profiles/:id/start', 200,
      { cdpReady: false, kernelBuild: 5, chromiumVersion: '152.0.7977.140', warnings: [] }, { times: 2 });
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done).toBe(1);
    expect(r.err()).toContain('CDP 仍未就绪（已重试一次）');
    expect(calls()).toEqual([
      'GET /profiles',
      'POST /profiles/p-a/start',
      'POST /profiles/p-a/stop',
      'POST /profiles/p-a/start',
      'POST /profiles/p-a/stop',
    ]);
    expect(fake.baselines.size).toBe(0);
  });

  const KC_BODY = { error: { code: 'keychain_timeout', message: '读取档案密钥超时' } };
  const KC_HINT = '应用在等系统钥匙串授权：在系统授权框里点「允许」或「始终允许」';

  it('keychain_timeout once: warns once, starts again, saves', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      fake.respond('POST', '/profiles/:id/start', 503, KC_BODY, { times: 1 });
      const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
      expect(await r.done, r.err()).toBe(0);
      expect(r.err().split(KC_HINT).length - 1).toBe(1);
      expect(r.err()).toContain(`[agilelynx] ${KC_HINT}`);
      expect(warn).not.toHaveBeenCalled();
      expect(calls().filter((c) => c === 'POST /profiles/p-a/start')).toHaveLength(2);
      expect(fake.baselines.size).toBe(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('keychain_timeout twice: fails with the hint and stops the profile', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      fake.respond('POST', '/profiles/:id/start', 503, KC_BODY);
      const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
      expect(await r.done).toBe(1);
      expect(r.err()).toContain('keychain_timeout');
      expect(r.err()).toContain(KC_HINT);
      expect(r.err().split(KC_HINT).length - 1).toBe(2); // the warning, then the error hint
      expect(warn).not.toHaveBeenCalled();
      expect(calls().filter((c) => c === 'POST /profiles/p-a/start')).toHaveLength(2);
      expect(calls().at(-1)).toBe('POST /profiles/p-a/stop');
      expect(fake.baselines.size).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });

  it('profile_busy tells the user to close the manual window', async () => {
    fake.respond('POST', '/profiles/:id/start', 409, { error: { code: 'profile_busy', message: '档案已被占用' } });
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done).toBe(1);
    expect(r.err()).toContain('[agilelynx] profile_busy：档案已被占用');
    expect(r.err()).toContain('请先关闭该档案的手工窗口');
    expect(fake.baselines.size).toBe(0);
  });

  it.each([
    [502, 'profile_key_lost'], [503, 'keychain_timeout'],
  ])('stops the profile when saving fails after start (%s %s)', async (status, code) => {
    fake.respond('PUT', '/profiles/:id/baseline', status, { error: { code, message: '基线保存失败' } });
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done).toBe(1);
    expect(r.err()).toContain(code);
    expect(r.out()).not.toContain('已保存基线');
    expect(calls().filter((call) => call === 'PUT /profiles/p-a/baseline')).toHaveLength(1);
    expect(calls().at(-1)).toBe('POST /profiles/p-a/stop');
  });

  it('unknown profile exits 1 without starting anything', async () => {
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'nope', '--no-wait']);
    expect(await r.done).toBe(1);
    expect(r.err()).toContain('profile_not_found');
    expect(calls().some((c) => c.endsWith('/start'))).toBe(false);
  });

  it('stdin closed before enter stops the profile and exits 1', async () => {
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a']);
    await expect.poll(() => r.out(), { timeout: 20_000 }).toContain('然后按回车');
    r.stdin.end();
    expect(await r.done).toBe(1);
    expect(calls().at(-1)).toBe('POST /profiles/p-a/stop');
    expect(fake.baselines.size).toBe(0);
  });

  it('missing required options is a usage error', async () => {
    const r = run(['baseline', 'save', '--profile', 'qa-a']);
    expect(await r.done).toBe(2);
    expect(r.err()).toContain('--env');
  });
});

describe('mergeOrigins', () => {
  it('adds missing keys to an existing origin (existing entries win) and appends new origins', () => {
    const state = {
      cookies: [],
      origins: [{ origin: 'https://a.test', localStorage: [{ name: 'k1', value: 'open-page' }] as unknown[] }],
    };
    mergeOrigins(state, [
      { origin: 'https://a.test', localStorage: [{ name: 'k1', value: 'probe' }, { name: 'k2', value: 'v2' }] },
      { origin: 'https://b.test', localStorage: [{ name: 'k3', value: 'v3' }] },
    ]);
    expect(state.origins).toEqual([
      { origin: 'https://a.test', localStorage: [{ name: 'k1', value: 'open-page' }, { name: 'k2', value: 'v2' }] },
      { origin: 'https://b.test', localStorage: [{ name: 'k3', value: 'v3' }] },
    ]);
  });
});

describe('agilelynx doctor', () => {
  it('doctor all green exit 0', async () => {
    const r = run(['doctor', '--env', specPath]);
    expect(await r.done).toBe(0);
    const lines = r.out().trim().split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(6);
    expect(lines.every((l) => l.startsWith('✓'))).toBe(true);
    expect(r.out()).toContain('anonymous');
    expect(calls().some((c) => c.endsWith('/start'))).toBe(false);
  });

  it('doctor without --env skips spec and profile lines', async () => {
    const r = run(['doctor']);
    expect(await r.done).toBe(0);
    expect(r.out()).not.toContain('Env Spec');
  });

  it('doctor missing app exit 1 and skips dependent checks', async () => {
    process.env['AGILELYNX_APP_DATA_DIR'] = join(work, 'no-such-dir');
    const r = run(['doctor', '--env', specPath]);
    expect(await r.done).toBe(1);
    const lines = r.out().trim().split('\n');
    expect(lines[0]).toMatch(/^✗ 发现文件/);
    expect(lines.filter((l) => l.includes('跳过')).length).toBeGreaterThanOrEqual(3);
    expect(lines.find((l) => l.includes('Env Spec'))).toMatch(/^✓/);
  });

  it('doctor reports a kernel that is not installed', async () => {
    await fake.close();
    fake = await startFakeApp({
      profiles: [{ id: 'p-a', name: 'qa-a', kernelMajor: major, running: false, hasBaseline: false }],
      kernels: [],
    });
    process.env['AGILELYNX_APP_DATA_DIR'] = fake.dir;
    const r = run(['doctor', '--env', specPath]);
    expect(await r.done).toBe(1);
    expect(r.out()).toMatch(/✗ 内核/);
  });

  it('doctor flags an invalid Env Spec and a missing Profile', async () => {
    writeFileSync(specPath, JSON.stringify({ version: 1, name: 'x', kernelMajor: major, profiles: ['ghost'] }));
    const r = run(['doctor', '--env', specPath]);
    expect(await r.done).toBe(1);
    expect(r.out()).toMatch(/✗ Profile/);
    writeFileSync(specPath, '{not json');
    const r2 = run(['doctor', '--env', specPath]);
    expect(await r2.done).toBe(1);
    expect(r2.out()).toMatch(/✗ Env Spec/);
    expect(r2.out()).toMatch(/✗ Profile.*跳过/);
  });

  it('doctor flags an app that is too old', async () => {
    await fake.close();
    fake = await startFakeApp({ apiVersion: 1 });
    process.env['AGILELYNX_APP_DATA_DIR'] = fake.dir;
    const r = run(['doctor']);
    expect(await r.done).toBe(1);
    expect(r.out()).toMatch(/✓ 发现文件/);
    expect(r.out()).toMatch(/✗ apiVersion/);
  });

  it('prints usage for unknown commands', async () => {
    const r = run(['frobnicate']);
    expect(await r.done).toBe(2);
    expect(r.err()).toContain('用法');
  });
});

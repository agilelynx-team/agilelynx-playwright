import { chromium } from '@playwright/test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../../src/cli.js';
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
async function seedLocalStorage(origin: string, key: string, value: string): Promise<void> {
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
});

const calls = () => fake.requests.filter((r) => r.path !== '/status').map((r) => `${r.method} ${r.path}`);

describe('agilelynx baseline save', () => {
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
    writeFileSync(specPath, JSON.stringify({ version: 1, name: 'cli', kernelMajor: major, profiles: ['qa-a'], baseUrl: `${origin}/app` }));
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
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
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done, r.err()).toBe(0);
    const saved = fake.baselines.get('p-a')!.storageState;
    const entry = saved.origins.find((o) => o.origin === 'http://localhost');
    expect(entry?.localStorage).toContainEqual({ name: 'cookie_site_key', value: 'cookie-site-value' });
  });

  it('save output never shows localStorage keys or values', async () => {
    const origin = 'http://quiet-origin.localhost:4174';
    await seedLocalStorage(origin, LS_KEY, LS_VALUE);
    writeFileSync(specPath, JSON.stringify({ version: 1, name: 'cli', kernelMajor: major, profiles: ['qa-a'], baseUrl: origin }));
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done, r.err()).toBe(0);
    expect(JSON.stringify(fake.baselines.get('p-a'))).toContain(LS_VALUE);
    const all = r.out() + r.err();
    expect(all).not.toContain(LS_KEY);
    expect(all).not.toContain(LS_VALUE);
    expect(all).toMatch(/已保存基线：\d+ 个站点，1 个 cookie/);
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

  it('profile_busy tells the user to close the manual window', async () => {
    fake.respond('POST', '/profiles/:id/start', 409, { error: { code: 'profile_busy', message: '档案已被占用' } });
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done).toBe(1);
    expect(r.err()).toContain('[agilelynx] profile_busy：档案已被占用');
    expect(r.err()).toContain('请先关闭该身份的手工窗口');
    expect(fake.baselines.size).toBe(0);
  });

  it('stops the profile when saving fails after start', async () => {
    fake.respond('PUT', '/profiles/:id/baseline', 502, { error: { code: 'profile_key_lost', message: '密钥丢失' } });
    const r = run(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
    expect(await r.done).toBe(1);
    expect(r.err()).toContain('profile_key_lost');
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

// The built `agilelynx` binary (dist/cli.js), spawned as a child process against the fake app.
import { test, expect, chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCdpBrowser, type CdpBrowser } from '../cdp-browser.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..', '..', 'dist', 'cli.js');
const VALUE = 'e2e-cookie-value-5b2e';

let cdp: CdpBrowser;
let fake: FakeApp;
let work: string;
let specPath: string;

function runCli(args: string[], opts: { env?: Record<string, string>; stdin?: string; cwd?: string } = {}) {
  const env = { ...process.env, AGILELYNX_APP_DATA_DIR: fake.dir, FORCE_COLOR: '0', ...opts.env };
  const child = spawn(process.execPath, [CLI, ...args], { env, cwd: opts.cwd ?? work, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => (err += d.toString()));
  if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
  const done = new Promise<{ code: number | null; out: string; err: string }>((resolve) =>
    child.once('close', (code) => resolve({ code, out, err })),
  );
  return { child, done, out: () => out };
}

test.beforeAll(async () => {
  test.setTimeout(60_000);
  if (!existsSync(CLI)) throw new Error('dist/cli.js is missing: run `npm run build` before `npm run test:e2e`');
  cdp = await startCdpBrowser();
  const browser = await chromium.connectOverCDP(cdp.endpoint);
  const major = Number(browser.version().split('.')[0]);
  await browser.contexts()[0]!.addCookies([{ name: 'sid', value: VALUE, url: 'http://localhost:1/' }]);
  await browser.close();
  fake = await startFakeApp({
    profiles: [{ id: 'p-a', name: 'qa-a', kernelMajor: major, running: false, hasBaseline: false }],
    kernels: [{ major, build: 5, chromiumVersion: `${major}.0.0.1`, supportEnds: null, source: 'manifest' }],
  });
  fake.setCdpEndpoint(cdp.endpoint);
  work = mkdtempSync(join(tmpdir(), 'agilelynx-cli-e2e-'));
  specPath = join(work, 'env.json');
  writeFileSync(specPath, JSON.stringify({ version: 1, name: 'cli-e2e', kernelMajor: major, profiles: ['qa-a'] }));
});

test.afterAll(async () => {
  await fake?.close();
  await cdp?.close();
  if (work) rmSync(work, { recursive: true, force: true });
});

test('dist/cli.js starts with a node shebang', () => {
  expect(readFileSync(CLI, 'utf8').split('\n')[0]).toBe('#!/usr/bin/env node');
});

test('doctor via the binary: all green, relative --env resolves against cwd', async () => {
  const r = await runCli(['doctor', '--env', 'env.json']).done;
  expect(r.err).toBe('');
  expect(r.out.trim().split('\n').every((l) => l.startsWith('✓'))).toBe(true);
  expect(r.code).toBe(0);
});

test('doctor via the binary: no app exits 1', async () => {
  const r = await runCli(['doctor'], { env: { AGILELYNX_APP_DATA_DIR: join(work, 'absent') } }).done;
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/^✗ 发现文件/);
});

test('baseline save via the binary waits for a line on stdin', async () => {
  fake.baselines.clear();
  const r = runCli(['baseline', 'save', '--env', specPath, '--profile', 'qa-a']);
  await expect.poll(() => r.out(), { timeout: 20_000 }).toContain('然后按回车');
  expect(fake.baselines.size).toBe(0);
  r.child.stdin.write('\n');
  const res = await r.done;
  expect(res.err).toBe('');
  expect(res.code).toBe(0);
  expect(res.out).toContain('已保存基线：0 个站点，1 个 cookie');
  expect(res.out).not.toContain(VALUE);
  expect(JSON.stringify(fake.baselines.get('p-a'))).toContain(VALUE);
});

test('baseline save --no-wait reports errors as code：message plus hint', async () => {
  fake.respond('POST', '/profiles/:id/start', 409, { error: { code: 'profile_busy', message: '档案已被占用' } }, { times: 1 });
  const r = await runCli(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']).done;
  expect(r.code).toBe(1);
  expect(r.err).toContain('[agilelynx] profile_busy：档案已被占用');
  expect(r.err).toContain('请先关闭该档案的手工窗口');
});

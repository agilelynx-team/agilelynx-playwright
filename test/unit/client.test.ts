import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppClient, REQUEST_TIMEOUT_MS, START_TIMEOUT_MS } from '../../src/client.js';
import { readDiscovery, resolveAppDataDir } from '../../src/discovery.js';
import { AgilelynxError, hintFor } from '../../src/errors.js';
import { CONNECT_RESERVE_MS, WORKER_SETUP_TIMEOUT_MS } from '../../src/session.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

let fake: FakeApp;
beforeEach(async () => { fake = await startFakeApp(); });
afterEach(async () => { await fake.close(); });

async function code(p: Promise<unknown>): Promise<AgilelynxError> {
  try { await p; } catch (e) { return e as AgilelynxError; }
  throw new Error('expected rejection');
}

describe('resolveAppDataDir', () => {
  const saved = process.env['AGILELYNX_APP_DATA_DIR'];
  afterEach(() => {
    if (saved === undefined) delete process.env['AGILELYNX_APP_DATA_DIR'];
    else process.env['AGILELYNX_APP_DATA_DIR'] = saved;
  });
  it('option beats env beats default', () => {
    process.env['AGILELYNX_APP_DATA_DIR'] = '/from/env';
    expect(resolveAppDataDir('/from/opt')).toBe('/from/opt');
    expect(resolveAppDataDir()).toBe('/from/env');
    delete process.env['AGILELYNX_APP_DATA_DIR'];
    if (process.platform === 'darwin') {
      expect(resolveAppDataDir()).toBe(join(homedir(), 'Library', 'Application Support', 'dev.agilelynx.desktop'));
    }
  });
});

describe('discovery', () => {
  it('reads port and token', async () => {
    expect(await readDiscovery(fake.dir)).toEqual({ port: fake.port, token: fake.token });
  });
  it('missing -> app_not_running', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'agilelynx-empty-'));
    try {
      const e = await code(readDiscovery(empty));
      expect(e.code).toBe('app_not_running');
      expect(e.hint).toContain('fallback');
    } finally { rmSync(empty, { recursive: true, force: true }); }
  });
  it('invalid port -> app_not_running', async () => {
    const d = mkdtempSync(join(tmpdir(), 'agilelynx-bad-'));
    try {
      writeFileSync(join(d, 'api_port'), 'abc');
      writeFileSync(join(d, 'api_token'), 'x');
      expect((await code(readDiscovery(d))).code).toBe('app_not_running');
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe('AppClient.connect', () => {
  it('apiVersion 1 -> app_too_old', async () => {
    await fake.close();
    fake = await startFakeApp({ apiVersion: 1 });
    expect((await code(AppClient.connect(fake.dir))).code).toBe('app_too_old');
  });
  it('discovery missing -> app_not_running', async () => {
    await fake.close();
    fake = await startFakeApp({ noDiscovery: true });
    expect((await code(AppClient.connect(fake.dir))).code).toBe('app_not_running');
  });
  it('status needs no auth header', async () => {
    const c = await AppClient.connect(fake.dir);
    expect(await c.status()).toEqual({ version: '0.0.0-fake', apiVersion: 2 });
    expect(fake.requests[0]!.headers['authorization']).toBeUndefined();
  });
});

describe('AppClient routes', () => {
  it('profiles/start/stop/baseline/runs/signals/license', async () => {
    const c = await AppClient.connect(fake.dir);
    const profiles = await c.profiles();
    expect(profiles.map((p) => p.name)).toEqual(['qa-a', 'qa-b']);
    fake.setCdpEndpoint('http://127.0.0.1:4242');
    const r = await c.start('p-a', { headless: true, runtime: { locale: 'ja-JP' } });
    expect(r.cdpEndpoint).toBe('http://127.0.0.1:4242');
    expect(r.cdpReady).toBe(true);
    expect(fake.requests.at(-1)!.body).toEqual({ headless: true, runtime: { locale: 'ja-JP' } });
    await c.stop('p-a');

    expect((await code(c.getBaseline('p-a'))).code).toBe('baseline_missing');
    const ss = { cookies: [], origins: [] };
    await c.putBaseline('p-a', ss);
    expect((await c.getBaseline('p-a')).storageState).toEqual(ss);

    const id = await c.createRun({ workers: 1, playwrightVersion: '1.64.0', packageVersion: '0.0.0', projects: [] });
    await c.patchRun(id, { status: 'passed', endedAt: 1 });
    await c.postSignals(id, [{ seq: 0, testId: null, status: 'passed' } as never]);
    expect(fake.runs.get(id)!.signals.size).toBe(1);
    expect((await code(c.postSignals('nope', []))).code).toBe('run_not_found');
    expect((await c.license()).mode).toBe('anonymous');
  });
});

describe('retry once', () => {
  it('401 re-reads discovery once then succeeds', async () => {
    const c = await AppClient.connect(fake.dir);
    fake.rotateToken();
    fake.clearRequests();
    expect(await c.profiles()).toHaveLength(2);
    expect(fake.requests.filter((r) => r.path === '/profiles')).toHaveLength(2);
  });
  it('401 persisting -> unauthorized, only one retry', async () => {
    const c = await AppClient.connect(fake.dir);
    fake.respond('GET', '/profiles', 401, { error: { code: 'unauthorized', message: 'x' } });
    fake.clearRequests();
    const e = await code(c.profiles());
    expect(e.code).toBe('unauthorized');
    expect(e.hint).toContain('重跑测试');
    expect(fake.requests).toHaveLength(2);
  });
  it('connection refused after restart retries once and succeeds', async () => {
    const c = await AppClient.connect(fake.dir);
    const oldPort = fake.port;
    await fake.restart();
    expect(fake.port).not.toBe(oldPort);
    expect(await c.profiles()).toHaveLength(2);
    expect(fake.requests.filter((r) => r.path === '/profiles')).toHaveLength(1);
  });
  it('app gone -> app_not_running', async () => {
    const c = await AppClient.connect(fake.dir);
    const dir = fake.dir;
    await fake.close();
    // discovery dir removed too
    const e = await code(c.profiles());
    expect(e.code).toBe('app_not_running');
    expect(dir).toBeTruthy();
    fake = await startFakeApp(); // so afterEach has something to close
  });
  it('POST is not retried on non-refused errors (5xx)', async () => {
    const c = await AppClient.connect(fake.dir);
    fake.respond('POST', '/runs', 500, { error: { code: 'internal', message: '内部错误' } });
    fake.clearRequests();
    expect((await code(c.createRun({} as never))).code).toBe('internal');
    expect(fake.requests).toHaveLength(1);
  });
});

describe('error bodies', () => {
  it('parses retryAfter and device counts', async () => {
    const c = await AppClient.connect(fake.dir);
    fake.respond('POST', '/profiles/:id/start', 429, {
      error: { code: 'ticket_unavailable', message: '请稍后重试', reason: 'rate_limited', retryAfter: 30 },
    });
    let e = await code(c.start('p-a', { headless: false, runtime: {} }));
    expect(e.code).toBe('ticket_unavailable');
    expect(e.reason).toBe('rate_limited');
    expect(e.retryAfter).toBe(30);
    expect(e.message).toBe('请稍后重试');
    expect(e.hint).toBe('30 秒后重试');

    fake.respond('POST', '/profiles/:id/start', 402, {
      error: { code: 'ticket_unavailable', message: '设备数已满', reason: 'payment_required', deviceLimit: 1, devicesBound: 2 },
    });
    e = await code(c.start('p-a', { headless: false, runtime: {} }));
    expect(e.details).toMatchObject({ deviceLimit: 1, devicesBound: 2 });
  });
  it('unknown code passes through with default hint', async () => {
    const c = await AppClient.connect(fake.dir);
    fake.respond('GET', '/license', 500, { error: { code: 'weird_thing', message: 'm' } });
    const e = await code(c.license());
    expect(e.code).toBe('weird_thing');
    expect(e.hint).toBe('详情见应用日志');
  });
  it('non-JSON error body -> internal', async () => {
    const c = await AppClient.connect(fake.dir);
    fake.respond('GET', '/license', 502, 'oops');
    expect((await code(c.license())).code).toBe('internal');
  });
});

describe('hintFor', () => {
  it('ticket_unavailable per reason', () => {
    const t = (reason: string, extra?: Parameters<typeof hintFor>[2]) => hintFor('ticket_unavailable', reason, extra);
    expect(t('registration_required')).toBe('打开 Agilelynx 应用侧栏底部的账号注册以继续');
    expect(t('unauthorized')).toBe('打开 Agilelynx 应用侧栏底部的账号重新登录');
    expect(t('payment_required')).toBe('账号设备数已满：在 Agilelynx 应用侧栏底部的账号里移除一台设备');
    expect(t('rate_limited', { retryAfter: 5 })).toBe('5 秒后重试');
    expect(t('service_unavailable', { retryAfter: 9 })).toBe('9 秒后重试');
    expect(t('generation_retired', { minKernelBuild: 7 })).toBe('请升级浏览器内核（最低构建 7）：在 Agilelynx 应用「测试场景」页的「浏览器版本」标签重新安装该大版本');
    expect(t('ticket_file_expired')).toBe('向管理员索取新票文件并在 Agilelynx 应用侧栏底部的账号里导入');
    for (const r of ['device_not_found', 'network', 'other']) expect(t(r)).toBe('详情见应用日志');
  });
  it('table rows', () => {
    expect(hintFor('app_not_running')).toContain("fallback: 'playwright'");
    expect(hintFor('app_too_old')).toContain('更新');
    expect(hintFor('profile_busy')).toContain('手工窗口');
    expect(hintFor('baseline_missing')).toContain('agilelynx baseline save');
    expect(hintFor('kernel_missing', undefined, { kernelMajor: 152 })).toContain('M152');
    expect(hintFor('profile_not_found')).toContain('Profile');
    expect(hintFor('profile_kernel_mismatch')).toContain('Profile');
    expect(hintFor('nope')).toBe('详情见应用日志');
  });
});

describe('token hygiene', () => {
  it('token never in error message/hint/stack/details, nor inspect/JSON of client', async () => {
    const c = await AppClient.connect(fake.dir);
    const tok = fake.token;
    expect(inspect(c, { depth: 5, showHidden: true })).not.toContain(tok);
    expect(JSON.stringify(c)).not.toContain(tok);
    expect(String(c)).not.toContain(tok);

    const errs: AgilelynxError[] = [];
    errs.push(await code(c.getBaseline('p-a')));
    fake.respond('GET', '/profiles', 401, { error: { code: 'unauthorized', message: 'x' } });
    errs.push(await code(c.profiles()));
    fake.clearOverrides();
    await fake.close();
    errs.push(await code(c.license()));
    fake = await startFakeApp();
    for (const e of errs) {
      const blob = [e.message, e.hint, e.stack, inspect(e, { depth: 6 }), JSON.stringify(e.details ?? null)].join('\n');
      expect(blob).not.toContain(tok);
      expect(blob).not.toContain('Bearer');
    }
  });
});

/** A bare HTTP server with discovery files: for responses the fake app cannot produce. */
async function rawApp(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'agilelynx-raw-'));
  writeFileSync(join(dir, 'api_port'), String((server.address() as AddressInfo).port));
  writeFileSync(join(dir, 'api_token'), 'raw-token');
  let hits = 0;
  server.on('request', () => hits++);
  return {
    dir,
    hits: () => hits,
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('request timeout', () => {
  it('a hung request -> app_timeout (not fallback-eligible), not retried', async () => {
    const app = await rawApp((req, res) => {
      if (req.url === '/api/v1/status') res.writeHead(200, { 'content-type': 'application/json' }).end('{"version":"x","apiVersion":2}');
      // anything else: never answered
    });
    try {
      const c = await AppClient.connect(app.dir, { timeoutMs: 200, startTimeoutMs: 200 });
      const e = await code(c.start('p-a', { headless: true, runtime: {} }));
      expect(e).toBeInstanceOf(AgilelynxError);
      expect(e.code).toBe('app_timeout');
      expect(e.hint).toBe('应用无响应：详情见应用日志');
      expect(app.hits()).toBe(2); // /status + one start, no retry
    } finally {
      await app.close();
    }
  });
  it('connection refused (discovery files still there) stays app_not_running', async () => {
    const server = createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    await new Promise((r) => server.close(r));
    const dir = mkdtempSync(join(tmpdir(), 'agilelynx-refused-'));
    try {
      writeFileSync(join(dir, 'api_port'), String(port));
      writeFileSync(join(dir, 'api_token'), 'x');
      const e = await code(AppClient.connect(dir, { timeoutMs: 200 }));
      expect(e.code).toBe('app_not_running');
      expect(e.message).toContain('连接被拒绝');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('the start timeout stays below the setup deadline so a keychain retry fits', () => {
    expect(2 * START_TIMEOUT_MS).toBeLessThanOrEqual(WORKER_SETUP_TIMEOUT_MS - REQUEST_TIMEOUT_MS - CONNECT_RESERVE_MS);
  });
  it('hintFor app_timeout', () => {
    expect(hintFor('app_timeout')).toBe('应用无响应：详情见应用日志');
  });
});

describe('/status 200 with an unusable body', () => {
  for (const [label, body] of [['empty', ''], ['non-JSON', '<html>hello</html>'], ['JSON but not an object', '"ok"']] as const) {
    it(`${label} -> app_not_running with a stale-discovery hint`, async () => {
      const app = await rawApp((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(body));
      try {
        const e = await code(AppClient.connect(app.dir));
        expect(e).toBeInstanceOf(AgilelynxError);
        expect(e.code).toBe('app_not_running');
        expect(e.hint).toBe('发现文件可能已过期：重启应用');
      } finally {
        await app.close();
      }
    });
  }
});

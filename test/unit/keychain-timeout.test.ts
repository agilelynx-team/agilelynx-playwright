import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppClient, REQUEST_TIMEOUT_MS, START_TIMEOUT_MS } from '../../src/client.js';
import type { EnvSpec } from '../../src/env-spec.js';
import { AgilelynxError, hintFor } from '../../src/errors.js';
import {
  fallbackEligible,
  openWorkerSession,
  CONNECT_RESERVE_MS,
  setupDeadline,
  startProfileReady,
  WORKER_SETUP_TIMEOUT_MS,
} from '../../src/session.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

const HINT = '应用在等系统钥匙串授权：在系统授权框里点「允许」或「始终允许」';
const KC = { error: { code: 'keychain_timeout', message: '读取档案密钥超时' } };
const spec = { kernelMajor: 152 } as EnvSpec;
const profile = { id: 'p-a', name: 'qa-a' };

let fake: FakeApp;
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(async () => {
  fake = await startFakeApp();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  warn.mockRestore();
  await fake.close();
});

const calls = (): string[] =>
  fake.requests.filter((r) => r.method === 'POST').map((r) => r.path.split('/')[3]!);

describe('keychain_timeout on start', () => {
  it('once then success: warns once, starts twice, succeeds', async () => {
    fake.respond('POST', '/profiles/:id/start', 503, KC, { times: 1 });
    const client = await AppClient.connect(fake.dir);
    const stop = vi.fn(async () => {});
    const r = await startProfileReady(client, profile, {}, spec, stop);
    expect(r.cdpEndpoint).toBeTruthy();
    expect(calls()).toEqual(['start', 'start']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain(HINT);
    expect(stop).not.toHaveBeenCalled();
  });

  it('twice: throws keychain_timeout with the hint and stops the profile', async () => {
    fake.respond('POST', '/profiles/:id/start', 503, KC);
    const client = await AppClient.connect(fake.dir);
    const stop = vi.fn(async () => {});
    const e = (await startProfileReady(client, profile, {}, spec, stop).catch((x: unknown) => x)) as AgilelynxError;
    expect(e).toBeInstanceOf(AgilelynxError);
    expect(e.code).toBe('keychain_timeout');
    expect(e.message).toBe('读取档案密钥超时');
    expect(e.hint).toBe(HINT);
    expect(calls()).toEqual(['start', 'start']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('hintFor entry', () => {
    expect(hintFor('keychain_timeout')).toBe(HINT);
  });

  it('is not a fallback code', () => {
    expect(fallbackEligible(new AgilelynxError('keychain_timeout', 'm', 'h'))).toBe(false);
  });

  it("fallback: 'playwright' still rethrows keychain_timeout", async () => {
    fake.respond('GET', '/profiles', 200, [{ id: 'p-a', name: 'qa-a', kernelMajor: 152, running: false, hasBaseline: false }]);
    fake.respond('POST', '/profiles/:id/start', 503, KC);
    const dir = mkdtempSync(join(tmpdir(), 'agilelynx-kc-'));
    try {
      writeFileSync(join(dir, 'env.json'), JSON.stringify({ version: 1, name: 'kc', kernelMajor: 152, profiles: ['qa-a'] }));
      const e = (await openWorkerSession(
        { envSpec: 'env.json', fallback: 'playwright', appDataDir: fake.dir },
        0,
        dir,
      ).catch((x: unknown) => x)) as AgilelynxError;
      expect(e.code).toBe('keychain_timeout');
      expect(e.hint).toBe(HINT);
      expect(calls().filter((c) => c === 'start')).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('start request timeout', () => {
  it('is longer than the app 60 s keychain cap; other requests keep 50 s', () => {
    expect(START_TIMEOUT_MS).toBe(75_000);
    expect(REQUEST_TIMEOUT_MS).toBe(50_000);
  });
  it('the latest start end plus the cleanup stop fit in the worker setup timeout', () => {
    // The baseline allowance must not let a start retry run later or spend the cleanup reserve.
    const t0 = 1_000_000;
    expect(setupDeadline(t0) - t0).toBe(170_000);
    expect(setupDeadline(t0) - t0 + 2 * REQUEST_TIMEOUT_MS + CONNECT_RESERVE_MS)
      .toBeLessThanOrEqual(WORKER_SETUP_TIMEOUT_MS);
    expect(2 * START_TIMEOUT_MS).toBeLessThanOrEqual(setupDeadline(t0) - t0);
    // start + keychain retry + cdpReady stop + second start would not fit: the guard refuses it.
    expect(2 * START_TIMEOUT_MS + REQUEST_TIMEOUT_MS + START_TIMEOUT_MS).toBeGreaterThan(setupDeadline(t0) - t0);
  });

  it('preserves a baseline keychain error after a start retry and waits for the one cleanup stop', async () => {
    fake.respond('POST', '/profiles/:id/start', 503, KC, { times: 1 });
    fake.respond('GET', '/profiles/:id/baseline', 503, KC);
    const heldStop = fake.holdResponse('POST', '/profiles/:id/stop');
    const dir = mkdtempSync(join(tmpdir(), 'agilelynx-kc-baseline-'));
    try {
      writeFileSync(join(dir, 'env.json'), JSON.stringify({ version: 1, name: 'kc', kernelMajor: 152, profiles: ['qa-a'] }));
      let settled = false;
      const result = openWorkerSession({ envSpec: 'env.json', fallback: 'playwright', freshStorage: true, appDataDir: fake.dir },
        0, dir).catch((error: unknown) => { settled = true; return error; });
      const stop = await heldStop;
      expect(settled).toBe(false);
      stop.reply(204);
      expect(await result).toMatchObject({ code: 'keychain_timeout', message: '读取档案密钥超时', hint: HINT });
      expect(fake.requests.filter(({ path }) => path.startsWith('/profiles/p-a/')).map(({ method, path }) => [method, path]))
        .toEqual([['POST', '/profiles/p-a/start'], ['POST', '/profiles/p-a/start'],
          ['GET', '/profiles/p-a/baseline'], ['POST', '/profiles/p-a/stop']]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a retry that cannot finish before the deadline is skipped; stop is still sent', async () => {
    fake.respond('POST', '/profiles/:id/start', 503, KC);
    const client = await AppClient.connect(fake.dir);
    const stop = vi.fn(async () => {});
    const e = (await startProfileReady(client, profile, {}, spec, stop, { deadline: Date.now() }).catch((x: unknown) => x)) as AgilelynxError;
    expect(e.code).toBe('keychain_timeout');
    expect(calls()).toEqual(['start']);
    expect(warn).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('cdpReady:false then keychain_timeout on the second start: no keychain retry, stop called', async () => {
    const client = await AppClient.connect(fake.dir);
    const stop = vi.fn(async () => {});
    // Newest override first: the first start answers cdpReady:false, the second keychain_timeout.
    fake.respond('POST', '/profiles/:id/start', 503, KC, { times: 1 });
    fake.respond('POST', '/profiles/:id/start', 200,
      { cdpReady: false, kernelBuild: 5, chromiumVersion: '152.0.7977.140', warnings: [] }, { times: 1 });
    const e = (await startProfileReady(client, profile, {}, spec, stop).catch((x: unknown) => x)) as AgilelynxError;
    expect(e.code).toBe('keychain_timeout');
    expect(calls()).toEqual(['start', 'stop', 'start']);
    expect(warn).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('warn callback replaces the default sink', async () => {
    fake.respond('POST', '/profiles/:id/start', 503, KC, { times: 1 });
    const client = await AppClient.connect(fake.dir);
    const lines: string[] = [];
    await startProfileReady(client, profile, {}, spec, async () => {}, { warn: (m) => lines.push(m) });
    expect(lines).toEqual([HINT]);
    expect(warn).not.toHaveBeenCalled();
  });

  async function slowApp(delayMs: number): Promise<{ dir: string; close(): Promise<void> }> {
    const server: Server = createServer((req, res) => {
      const json = (s: number, b: unknown) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
      if (req.url === '/api/v1/status') return json(200, { version: 'x', apiVersion: 2 });
      setTimeout(() => json(200, { cdpReady: true, cdpEndpoint: 'http://x', kernelBuild: 1, chromiumVersion: '', warnings: [] }), delayMs);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const dir = mkdtempSync(join(tmpdir(), 'agilelynx-slow-'));
    writeFileSync(join(dir, 'api_port'), String((server.address() as AddressInfo).port));
    writeFileSync(join(dir, 'api_token'), 't');
    return {
      dir,
      close: async () => {
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  it('start waits past the ordinary timeout, other requests do not', async () => {
    const app = await slowApp(400);
    try {
      const c = await AppClient.connect(app.dir, { timeoutMs: 150, startTimeoutMs: 3000 });
      expect((await c.start('p', {})).cdpReady).toBe(true);
      const e = (await c.profiles().catch((x: unknown) => x)) as AgilelynxError;
      expect(e.code).toBe('app_timeout');
    } finally {
      await app.close();
    }
  });

  it('start itself times out at the start timeout', async () => {
    const app = await slowApp(5000);
    try {
      const c = await AppClient.connect(app.dir, { timeoutMs: 3000, startTimeoutMs: 150 });
      const e = (await c.start('p', {}).catch((x: unknown) => x)) as AgilelynxError;
      expect(e.code).toBe('app_timeout');
    } finally {
      await app.close();
    }
  });
});

// Fake Agilelynx local API: a real HTTP server on 127.0.0.1 with discovery files.
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KernelItem, ProfileItem, Signal, StorageState } from '../src/client.js';

export interface Req {
  method: string;
  /** Path without the /api/v1 prefix and without the query string, e.g. /profiles/p1/start. */
  path: string;
  query: string;
  headers: Record<string, string | string[] | undefined>;
  /** Parsed JSON body, or undefined when empty / not JSON. */
  body: unknown;
}

export interface FakeAppOptions {
  profiles?: ProfileItem[];
  apiVersion?: number;
  version?: string;
  cdpEndpoint?: string;
  /** Installed kernels returned by GET /kernels (default: one entry for major 152). */
  kernels?: KernelItem[];
  /** Skip writing discovery files (for "app not running" cases). */
  noDiscovery?: boolean;
  runId?: (sequence: number) => string;
}

interface Override {
  method: string;
  pathPattern: string | RegExp;
  times: number;
  handle(req: Req, res: ServerResponse): void;
}

interface HeldResponse {
  request: Req;
  reply(status: number, body?: unknown): void;
}

export interface FakeRun {
  id: string;
  body: unknown;
  patches: unknown[];
  signals: Map<number, Signal>;
}

export interface FakeApp {
  /** Temp app-data directory holding api_port / api_token. */
  readonly dir: string;
  readonly port: number;
  readonly token: string;
  readonly requests: Req[];
  readonly baselines: Map<string, { storageState: StorageState; savedAt: number }>;
  readonly runs: Map<string, FakeRun>;
  /** Override a route. pathPattern: string with `:param` segments (relative to /api/v1) or RegExp. */
  respond(
    method: string,
    pathPattern: string | RegExp,
    status: number,
    body?: unknown,
    opts?: { times?: number },
  ): void;
  intercept(method: string, pathPattern: string | RegExp,
    handle: (request: Req, response: ServerResponse) => void): void;
  /** Intercept one authenticated request (or the public status handshake) and let the test reply. */
  holdResponse(method: string, pathPattern: string | RegExp): Promise<HeldResponse>;
  clearOverrides(): void;
  clearRequests(): void;
  /** Close, listen on a new port with a new token, rewrite discovery files. */
  restart(): Promise<void>;
  /** Same port, new token, rewrite api_token (old clients get 401). */
  rotateToken(): void;
  /** Endpoint returned by `start`; with `profileId`, only for that profile (overrides the default). */
  setCdpEndpoint(url: string, profileId?: string): void;
  close(): Promise<void>;
}

function matchPath(pattern: string | RegExp, path: string): boolean {
  if (pattern instanceof RegExp) return pattern.test(path);
  if (pattern === '*') return true;
  const p = pattern.split('/');
  const a = path.split('/');
  if (p.length !== a.length) return false;
  return p.every((seg, i) => seg.startsWith(':') || seg === a[i]);
}

const newToken = (): string => randomBytes(32).toString('hex');
const errBody = (code: string, message: string, extra: Record<string, unknown> = {}) => ({
  error: { code, message, ...extra },
});

const DEFAULT_PROFILES: ProfileItem[] = [
  { id: 'p-a', name: 'qa-a', kernelMajor: 152, running: false, hasBaseline: false },
  { id: 'p-b', name: 'qa-b', kernelMajor: 152, running: false, hasBaseline: false },
];

export async function startFakeApp(opts: FakeAppOptions = {}): Promise<FakeApp> {
  const dir = mkdtempSync(join(tmpdir(), 'agilelynx-fake-'));
  mkdirSync(dir, { recursive: true });
  let token = newToken();
  let port = 0;
  let cdpEndpoint = opts.cdpEndpoint ?? 'http://127.0.0.1:9222';
  const cdpEndpoints = new Map<string, string>();
  const profiles = (opts.profiles ?? DEFAULT_PROFILES).map((p) => ({ ...p }));
  const requests: Req[] = [];
  const overrides: Override[] = [];
  const baselines = new Map<string, { storageState: StorageState; savedAt: number }>();
  const runs = new Map<string, FakeRun>();
  let runSeq = 0;
  let server: Server;

  const writeDiscovery = (): void => {
    if (opts.noDiscovery) return;
    writeFileSync(join(dir, 'api_port'), String(port), { mode: 0o600 });
    writeFileSync(join(dir, 'api_token'), token, { mode: 0o600 });
  };

  const send = (res: ServerResponse, status: number, body?: unknown): void => {
    if (status === 204 || body === undefined) {
      res.writeHead(status).end();
      return;
    }
    const text = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json' }).end(text);
  };

  const route = (req: Req, res: ServerResponse): void => {
    const { method, path, body } = req;
    const bodyObj = (body ?? {}) as Record<string, unknown>;
    let m: RegExpMatchArray | null;
    if (method === 'GET' && path === '/status') {
      return send(res, 200, { version: opts.version ?? '0.0.0-fake', apiVersion: opts.apiVersion ?? 2 });
    }
    if (method === 'GET' && path === '/profiles') return send(res, 200, profiles.map((p) => ({
      ...p,
      hasBaseline: baselines.has(p.id),
    })));
    // Policy-specific tests override this route; the default fake allows its fixture profiles.
    if (method === 'GET' && path === '/profile-access') return send(res, 200, {
      schemaVersion: 1, scope: 'device_local_library', generation: 0, selectionRevision: 0,
      state: 'authorized', limit: { kind: 'unlimited' }, used: profiles.length, reserved: 0,
      canCreate: true, selectedProfileIds: profiles.map((p) => p.id),
      profiles: profiles.map((p) => ({ id: p.id, selected: true, canStart: true, reason: null, occupied: false })),
    });
    if (method === 'GET' && path === '/kernels') {
      return send(res, 200, opts.kernels ?? [{ major: 152, build: 5, chromiumVersion: '152.0.7977.140', supportEnds: null, source: 'manifest' }]);
    }
    if (method === 'GET' && path === '/license') {
      return send(res, 200, {
        tier: null, ticketExp: null, source: null, needsRegistration: false, renewAfter: null,
        generation: null, mode: 'anonymous', sessionExpiresAt: null, deviceStatus: null,
      });
    }
    if (method === 'POST' && path === '/runs') {
      runSeq += 1;
      const id = opts.runId?.(runSeq) ?? `run-${runSeq}`;
      runs.set(id, { id, body, patches: [], signals: new Map() });
      return send(res, 201, { id });
    }
    if ((m = path.match(/^\/runs\/([^/]+)(\/signals)?$/))) {
      const run = runs.get(m[1]!);
      if (!run) return send(res, 404, errBody('run_not_found', '运行不存在'));
      if (m[2] && method === 'POST') {
        const list = (bodyObj['signals'] ?? []) as Signal[];
        for (const s of list) run.signals.set(s.seq, s);
        return send(res, 204);
      }
      if (!m[2] && method === 'PATCH') {
        run.patches.push(body);
        return send(res, 204);
      }
    }
    if ((m = path.match(/^\/profiles\/([^/]+)\/(start|stop|baseline)$/))) {
      const [, id, action] = m as unknown as [string, string, string];
      const prof = profiles.find((p) => p.id === id);
      if (action === 'stop' && method === 'POST') {
        if (prof) prof.running = false;
        return send(res, 204);
      }
      if (!prof) return send(res, 404, errBody('profile_not_found', '档案不存在'));
      if (action === 'start' && method === 'POST') {
        prof.running = true;
        return send(res, 200, {
          cdpReady: true, cdpEndpoint: cdpEndpoints.get(id) ?? cdpEndpoint, kernelBuild: 5, chromiumVersion: '152.0.7977.140', warnings: [],
        });
      }
      if (action === 'baseline') {
        if (method === 'GET') {
          const b = baselines.get(id);
          return b ? send(res, 200, b) : send(res, 404, errBody('baseline_missing', '该档案尚无基线'));
        }
        if (method === 'PUT') {
          baselines.set(id, { storageState: body as StorageState, savedAt: Math.floor(Date.now() / 1000) });
          return send(res, 204);
        }
        if (method === 'DELETE') {
          baselines.delete(id);
          return send(res, 204);
        }
      }
    }
    send(res, 404, errBody('not_implemented', `fake app: no route ${method} ${path}`));
  };

  const handler = (incoming: IncomingMessage, res: ServerResponse): void => {
    const chunks: Buffer[] = [];
    incoming.on('data', (c: Buffer) => chunks.push(c));
    incoming.on('end', () => {
      const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname.replace(/^\/api\/v1/, '');
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      if (raw.length > 0) {
        try { body = JSON.parse(raw); } catch { body = undefined; }
      }
      const req: Req = {
        method: incoming.method ?? 'GET', path, query: url.search,
        headers: { ...incoming.headers }, body,
      };
      requests.push(req);
      if (path !== '/status' && incoming.headers.authorization !== `Bearer ${token}`) {
        return send(res, 401, errBody('unauthorized', '令牌缺失或错误'));
      }
      const ov = overrides.find((o) => o.times > 0 && o.method === req.method && matchPath(o.pathPattern, path));
      if (ov) {
        if (ov.times !== Infinity) ov.times -= 1;
        return ov.handle(req, res);
      }
      route(req, res);
    });
  };

  const listen = (): Promise<void> =>
    new Promise((resolve, reject) => {
      server = createServer(handler);
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        port = (server.address() as AddressInfo).port;
        resolve();
      });
    });
  const shut = (): Promise<void> =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });

  await listen();
  writeDiscovery();

  return {
    dir,
    get port() { return port; },
    get token() { return token; },
    requests, baselines, runs,
    respond(method, pathPattern, status, body, o) {
      overrides.unshift({
        method: method.toUpperCase(), pathPattern, times: o?.times ?? Infinity,
        handle: (_req, res) => send(res, status, body),
      });
    },
    intercept(method, pathPattern, handle) {
      overrides.unshift({ method: method.toUpperCase(), pathPattern, times: Infinity, handle });
    },
    holdResponse(method, pathPattern) {
      return new Promise((resolve) => {
        overrides.unshift({
          method: method.toUpperCase(), pathPattern, times: 1,
          handle(request, res) {
            resolve({ request, reply: (status, body) => send(res, status, body) });
          },
        });
      });
    },
    clearOverrides() { overrides.length = 0; },
    clearRequests() { requests.length = 0; },
    async restart() {
      const old = port;
      await shut();
      do {
        await listen();
        if (port === old) await shut();
      } while (port === old);
      token = newToken();
      writeDiscovery();
    },
    rotateToken() {
      token = newToken();
      writeDiscovery();
    },
    setCdpEndpoint(url, profileId) {
      if (profileId === undefined) cdpEndpoint = url;
      else cdpEndpoints.set(profileId, url);
    },
    async close() {
      await shut();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

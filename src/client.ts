import { readDiscovery } from './discovery.js';
import { AgilelynxError, errorFromBody, hintFor } from './errors.js';

export interface ProfileItem {
  id: string;
  name: string;
  kernelMajor: number;
  running: boolean;
  hasBaseline: boolean;
}

export interface KernelItem {
  major: number;
  build: number;
  chromiumVersion: string;
  supportEnds: string | null;
  source: 'manifest' | 'dev';
}

export interface StartRuntime {
  timezoneId?: string;
  locale?: string;
}
export interface StartBody {
  headless?: boolean;
  runtime?: StartRuntime;
}
export interface StartResult {
  cdpReady: boolean;
  cdpEndpoint?: string;
  kernelBuild: number;
  chromiumVersion: string;
  warnings: string[];
}

export interface StorageState {
  cookies: unknown[];
  origins: { origin: string; localStorage: unknown[] }[];
  [k: string]: unknown;
}

export interface NewRunProject {
  project: string;
  envSpecPath?: string | null;
  envSpec: object;
  kernelMajor: number;
  profiles: string[];
  mode: 'agilelynx' | 'fallback';
}
export interface NewRun {
  workers: number;
  playwrightVersion: string;
  packageVersion: string;
  projects: NewRunProject[];
}
export interface RunPatch {
  status?: 'running' | 'passed' | 'failed' | 'interrupted' | 'timedout';
  endedAt?: number;
  totals?: { passed: number; failed: number; flaky: number; skipped: number };
  projects?: { project: string; kernelBuild?: number; chromiumVersion?: string; mode?: 'agilelynx' | 'fallback' }[];
}
export interface SignalAttachment {
  name?: string | null;
  path?: string | null;
  contentType?: string | null;
}
export interface Signal {
  seq: number;
  testId?: string | null;
  titlePath?: string[] | null;
  file?: string | null;
  line?: number | null;
  project?: string | null;
  status?: string | null;
  expectedStatus?: string | null;
  durationMs?: number | null;
  retry?: number | null;
  parallelIndex?: number | null;
  profileName?: string | null;
  errorMessage?: string | null;
  consoleErrors?: number | null;
  failedRequests?: number | null;
  attachments?: SignalAttachment[] | null;
}

export interface LicenseStatus {
  tier: string | null;
  ticketExp: number | null;
  source: 'server' | 'dev' | 'file' | null;
  needsRegistration: boolean;
  renewAfter: number | null;
  generation: string | null;
  mode: 'anonymous' | 'account' | 'enterprise_file';
  retryAt?: number;
  sessionExpiresAt: number | null;
  deviceStatus: string | null;
}

const REQUEST_TIMEOUT_MS = 120_000;

function isConnRefused(err: unknown): boolean {
  const seen = new Set<unknown>();
  const walk = (e: unknown): boolean => {
    if (e === null || typeof e !== 'object' || seen.has(e)) return false;
    seen.add(e);
    const o = e as { code?: unknown; cause?: unknown; errors?: unknown };
    if (o.code === 'ECONNREFUSED') return true;
    if (walk(o.cause)) return true;
    return Array.isArray(o.errors) && o.errors.some(walk);
  };
  return walk(err);
}

const notRunning = (why: string): AgilelynxError =>
  new AgilelynxError('app_not_running', `无法连接 Agilelynx 应用（${why}）`, hintFor('app_not_running'));

/** REST client for the local app API. The token is held in a private field only. */
export class AppClient {
  readonly #dir: string;
  #port: number;
  #token: string;

  private constructor(dir: string, port: number, token: string) {
    this.#dir = dir;
    this.#port = port;
    this.#token = token;
  }

  static async connect(dir: string): Promise<AppClient> {
    const { port, token } = await readDiscovery(dir);
    const client = new AppClient(dir, port, token);
    const st = await client.status();
    if (!(st.apiVersion >= 2)) {
      throw new AgilelynxError(
        'app_too_old',
        `应用的本地 API 版本过低（apiVersion ${st.apiVersion}，需要 2 或更高）`,
        hintFor('app_too_old'),
      );
    }
    return client;
  }

  toJSON(): Record<string, never> {
    return {};
  }

  status(): Promise<{ version: string; apiVersion: number }> {
    return this.#request('GET', '/status', undefined, false);
  }
  profiles(): Promise<ProfileItem[]> {
    return this.#request('GET', '/profiles');
  }
  kernels(): Promise<KernelItem[]> {
    return this.#request('GET', '/kernels');
  }
  start(id: string, body: StartBody): Promise<StartResult> {
    return this.#request('POST', `/profiles/${encodeURIComponent(id)}/start`, body);
  }
  async stop(id: string): Promise<void> {
    await this.#request('POST', `/profiles/${encodeURIComponent(id)}/stop`);
  }
  getBaseline(id: string): Promise<{ storageState: StorageState; savedAt: number }> {
    return this.#request('GET', `/profiles/${encodeURIComponent(id)}/baseline`);
  }
  async putBaseline(id: string, s: StorageState): Promise<void> {
    await this.#request('PUT', `/profiles/${encodeURIComponent(id)}/baseline`, s);
  }
  async createRun(body: NewRun): Promise<string> {
    return (await this.#request<{ id: string }>('POST', '/runs', body)).id;
  }
  async patchRun(id: string, body: RunPatch): Promise<void> {
    await this.#request('PATCH', `/runs/${encodeURIComponent(id)}`, body);
  }
  async postSignals(id: string, signals: Signal[]): Promise<void> {
    await this.#request('POST', `/runs/${encodeURIComponent(id)}/signals`, { signals });
  }
  license(): Promise<LicenseStatus> {
    return this.#request('GET', '/license');
  }

  async #once(method: string, path: string, body: unknown, auth: boolean): Promise<Response> {
    const headers: Record<string, string> = {};
    if (auth) headers['authorization'] = `Bearer ${this.#token}`;
    let payload: string | undefined;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
    if (payload !== undefined) init.body = payload;
    return fetch(`http://127.0.0.1:${this.#port}/api/v1${path}`, init);
  }

  async #reload(): Promise<void> {
    const d = await readDiscovery(this.#dir);
    this.#port = d.port;
    this.#token = d.token;
  }

  /**
   * One request with at most one retry. Retried only when nothing could have been
   * processed: connection refused, or a 401 (Bearer rejected). Any other failure
   * is not retried, so non-idempotent calls never run twice.
   */
  async #request<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    let res: Response | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await this.#once(method, path, body, auth);
      } catch (err) {
        if (!isConnRefused(err)) {
          throw notRunning(err instanceof Error && err.name === 'TimeoutError' ? '请求超时' : '连接失败');
        }
        if (attempt === 1) throw notRunning('连接被拒绝');
        await this.#reload(); // throws app_not_running when files are gone
        continue;
      }
      if (res.status === 401 && auth && attempt === 0) {
        await res.arrayBuffer().catch(() => undefined);
        await this.#reload();
        continue;
      }
      break;
    }
    const r = res!;
    if (r.status === 204) return undefined as T;
    const text = await r.text();
    let parsed: unknown;
    try {
      parsed = text.length > 0 ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (r.ok) return parsed as T;
    if (r.status === 401 && auth) {
      throw new AgilelynxError('unauthorized', '应用拒绝了本地 API 鉴权', hintFor('unauthorized'));
    }
    throw errorFromBody(parsed, r.status);
  }
}

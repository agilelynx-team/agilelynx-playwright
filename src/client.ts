import { readDiscovery, readPinnedDiscovery } from './discovery.js';
import { AgilelynxError, errorFromBody, hintFor } from './errors.js';
import type { ScenarioSpec } from './env-spec.js';
import { captureForClient, FailureCaptureClient, type CaptureRunState } from './failure-capture.js';
import { checkpointError, checkpointForClient, CheckpointTransport } from './checkpoint-run.js';
import { parseProfileAccess, type ProfileAccessStatus } from './profile-access.js';
import { rawTraceForClient, rawTraceSignalBody, RawTraceClient, type RawTraceSignalBatch } from './raw-trace-client.js';
import { parseAccountContext, ScopedClient, scopeChanged, type AccountContext } from './scoped-client.js';
export type { ProfileAccessStatus, ProfileAccessItem, ProfileAccessLimit } from './profile-access.js';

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

/**
 * Per-request timeout. Kept well under the worker setup timeout (session.ts): a hung `start`
 * must time out and still leave room for the `stop` sent while cleaning up.
 */
export const REQUEST_TIMEOUT_MS = 50_000;

/**
 * Timeout of `POST /profiles/{id}/start` only: above the app's 60 s cap on the keychain wait, so the
 * app answers `keychain_timeout` before this side gives up with `app_timeout`.
 */
export const START_TIMEOUT_MS = 75_000;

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

/** The app took the connection but never answered: not a missing app, so never a fallback case. */
const timedOut = (method: string, path: string, ms: number): AgilelynxError =>
  new AgilelynxError('app_timeout', `Agilelynx 应用在 ${Math.round(ms / 1000)} 秒内没有响应 ${method} ${path}`, hintFor('app_timeout'));

const isTimeout = (err: unknown): boolean => err instanceof Error && err.name === 'TimeoutError';

/** REST client for the local app API. The token is held in a private field only. */
export class AppClient {
  readonly #dir: string;
  readonly #timeoutMs: number;
  readonly #startTimeoutMs: number;
  #port: number;
  #token: string;
  #apiVersion = 2;
  #teamWorkspaces = false;
  #context?: Promise<AccountContext>;
  #checkpointStamp?: string;
  #writer = new AbortController();

  private constructor(dir: string, port: number, token: string, timeoutMs: number, startTimeoutMs: number) {
    this.#dir = dir;
    this.#port = port;
    this.#token = token;
    this.#timeoutMs = timeoutMs;
    this.#startTimeoutMs = startTimeoutMs;
  }

  /** `opts` are for this package's own tests; they default to REQUEST_TIMEOUT_MS / START_TIMEOUT_MS. */
  static async connect(dir: string, opts: { timeoutMs?: number; startTimeoutMs?: number } = {}): Promise<AppClient> {
    const { port, token } = await readDiscovery(dir);
    const client = new AppClient(dir, port, token, opts.timeoutMs ?? REQUEST_TIMEOUT_MS, opts.startTimeoutMs ?? START_TIMEOUT_MS);
    return client.#initialize(await client.status());
  }

  static async [checkpointForClient](dir: string, deadline: number, cancel?: AbortSignal): Promise<AppClient> {
    const budget = CheckpointTransport.signal(deadline);
    const locator = await readPinnedDiscovery(dir, cancel ? AbortSignal.any([budget, cancel]) : budget).catch(() => {
      throw checkpointError(cancel?.aborted ? 'checkpoint_run_cancelled' : budget.aborted ? 'app_timeout' : 'checkpoint_unavailable');
    });
    const transport = await CheckpointTransport.open(dir, locator, undefined, deadline, locator.stamp);
    const status = await transport.request('GET', '/status', undefined, false, deadline, { cancel, authenticate: false });
    if (status.status !== 200) throw checkpointError('checkpoint_unavailable');
    const client = new AppClient(dir, locator.port, locator.token, REQUEST_TIMEOUT_MS, START_TIMEOUT_MS).#initialize(status.body);
    client.#checkpointStamp = locator.stamp;
    if (client.apiVersion >= 3) {
      const reply = await transport.request('GET', '/context', undefined, false, deadline, { cancel });
      if (reply.status !== 200) throw checkpointError(reply.status === 401 ? 'unauthorized' : 'local_scope_changed');
      client.#context = Promise.resolve(parseAccountContext(reply.body));
    }
    return client;
  }

  #initialize(st: unknown): this {
    // A 200 that is not a JSON object is some other program on a port the app no longer holds.
    if (st === null || typeof st !== 'object' || Array.isArray(st)) {
      throw new AgilelynxError(
        'app_not_running',
        `api_port 指向的端口上不是 Agilelynx 应用（GET /status 的响应不是 JSON 对象）`,
        '发现文件可能已过期：重启应用',
      );
    }
    const { apiVersion, capabilities } = st as { apiVersion?: unknown; capabilities?: unknown };
    if (!(typeof apiVersion === 'number' && apiVersion >= 2)) {
      throw new AgilelynxError(
        'app_too_old',
        `应用的本地 API 版本过低（apiVersion ${String(apiVersion)}，需要 2 或更高）`,
        hintFor('app_too_old'),
      );
    }
    this.#apiVersion = apiVersion;
    this.#teamWorkspaces = apiVersion >= 3 && Array.isArray(capabilities) && capabilities.includes('team-workspaces-v1');
    return this;
  }

  async workspace(spec?: ScenarioSpec, expectedContext?: string): Promise<ScopedClient | undefined> {
    if (spec?.version === 2 && !this.#teamWorkspaces) {
      throw new AgilelynxError('app_too_old', '应用尚未启用团队工作区 API3', hintFor('app_too_old'));
    }
    if (this.#apiVersion < 3) {
      if (expectedContext !== undefined) throw scopeChanged();
      return undefined;
    }
    this.#context ??= this.#request('GET', '/context').then(parseAccountContext);
    const context = await this.#context;
    if (expectedContext !== undefined && context.accountContextId !== expectedContext) throw scopeChanged();
    return new ScopedClient(
      context.accountContextId,
      spec?.version === 2 ? spec.workspaceId : context.personalWorkspaceId,
      spec?.version === 2 ? spec.groupId : undefined,
      (method, path, body, timeout, rawTrace) => this.#request(method, path, body, true, timeout, context, rawTrace),
      this.#timeoutMs,
      this.#startTimeoutMs,
    );
  }

  get apiVersion(): number { return this.#apiVersion; }

  async [rawTraceForClient](id: string, scope?: ScopedClient): Promise<RawTraceClient | undefined> {
    if (scope?.groupId !== undefined || (this.#apiVersion >= 3) !== !!scope) return undefined;
    const locator = { port: this.#port, token: this.#token };
    const writer = this.#writer.signal;
    const context = scope ? await this.#context : undefined;
    if (scope && (!context || scope.contextId !== context.accountContextId || scope.workspaceId !== context.personalWorkspaceId))
      return undefined;
    return new RawTraceClient(this.#dir, locator, id, context, writer);
  }

  async [checkpointForClient](scope: ScopedClient | undefined, deadline: number, expectedStamp?: string): Promise<CheckpointTransport> {
    if (scope?.groupId !== undefined || (this.#apiVersion >= 3) !== !!scope) throw checkpointError('checkpoint_unavailable');
    const context = scope ? await this.#context : undefined;
    if (scope && (!context || scope.contextId !== context.accountContextId || scope.workspaceId !== context.personalWorkspaceId))
      throw checkpointError('local_scope_changed');
    return CheckpointTransport.open(this.#dir, { port: this.#port, token: this.#token }, context, deadline, expectedStamp ?? this.#checkpointStamp);
  }

  [captureForClient](state: CaptureRunState, scope?: ScopedClient, expectedStamp?: string,
    deadline = performance.now() + 5_000): Promise<FailureCaptureClient | undefined> {
    if (scope?.groupId !== undefined || (this.#apiVersion >= 3 && (!scope || !this.#context)) ||
        (this.#apiVersion < 3 && scope)) return Promise.resolve(undefined);
    const locator = { port: this.#port, token: this.#token };
    if (!scope) return FailureCaptureClient.open(this.#dir, state, locator, deadline, undefined, expectedStamp);
    return this.#context!.then((context) => scope.contextId === context.accountContextId &&
      scope.workspaceId === context.personalWorkspaceId
      ? FailureCaptureClient.open(this.#dir, state, locator, deadline, context) : undefined);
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
  async profileAccess(): Promise<ProfileAccessStatus> {
    return parseProfileAccess(await this.#request('GET', '/profile-access'));
  }
  kernels(): Promise<KernelItem[]> {
    return this.#request('GET', '/kernels');
  }
  start(id: string, body: StartBody): Promise<StartResult> {
    return this.#request('POST', `/profiles/${encodeURIComponent(id)}/start`, body, true, this.#startTimeoutMs);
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
  async postSignals(id: string, signals: Signal[], rawTrace?: RawTraceSignalBatch): Promise<void> {
    await this.#request('POST', `/runs/${encodeURIComponent(id)}/signals`, { signals }, true, this.#timeoutMs, undefined, rawTrace);
  }
  license(): Promise<LicenseStatus> {
    return this.#request('GET', '/license');
  }

  async #once(
    method: string, path: string, body: unknown, auth: boolean, timeoutMs: number,
    context?: AccountContext, discovery = { port: this.#port, token: this.#token },
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (auth) headers['authorization'] = `Bearer ${discovery.token}`;
    if (context) headers['x-agilelynx-context'] = context.accountContextId;
    let payload: string | undefined;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(timeoutMs) };
    if (payload !== undefined) init.body = payload;
    return fetch(`http://127.0.0.1:${discovery.port}/api/v1${path}`, { ...init, redirect: 'error' });
  }

  async #reload(context?: AccountContext, timeoutMs = this.#timeoutMs): Promise<void> {
    this.#invalidateWriter();
    const d = await readDiscovery(this.#dir);
    if (context) {
      let current: AccountContext;
      try {
        const response = await this.#once('GET', '/context', undefined, true, timeoutMs, undefined, d);
        current = parseAccountContext(await this.#read(response, 'GET', '/context', true, timeoutMs));
      } catch (error) {
        if (error instanceof AgilelynxError) throw error;
        if (isTimeout(error)) throw timedOut('GET', '/context', timeoutMs);
        throw notRunning('无法重新核对应用主体');
      }
      if (current.accountContextId !== context.accountContextId ||
          current.personalWorkspaceId !== context.personalWorkspaceId || current.accountId !== context.accountId) {
        throw scopeChanged();
      }
    }
    this.#port = d.port;
    this.#token = d.token;
  }

  #invalidateWriter(): void {
    this.#writer.abort();
    this.#writer = new AbortController();
  }

  /**
   * One request with at most one retry. Retried only when nothing could have been
   * processed: connection refused, or a 401 (Bearer rejected). Any other failure
   * is not retried, so non-idempotent calls never run twice.
   */
  async #request<T>(method: string, path: string, body?: unknown, auth = true, timeoutMs = this.#timeoutMs,
    context?: AccountContext, rawTrace?: RawTraceSignalBatch): Promise<T> {
    const deadline = context ? performance.now() + timeoutMs : undefined;
    const remaining = (): number => {
      if (deadline === undefined) return timeoutMs;
      const ms = Math.ceil(deadline - performance.now());
      if (ms <= 0) throw timedOut(method, path, timeoutMs);
      return ms;
    };
    let res: Response | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const locator = { port: this.#port, token: this.#token };
        const payload = rawTrace ? await rawTraceSignalBody((body as { signals: Signal[] }).signals, rawTrace, locator, context, attempt !== 0) : body;
        if (rawTrace && (!rawTrace.trace.ready || rawTrace.cancel?.aborted || rawTrace.beforeDeadline?.() === false))
          rawTrace.sent.clear();
        res = await this.#once(method, path, rawTrace && rawTrace.sent.size === 0 ? body : payload, auth, remaining(), context);
      } catch (err) {
        if (err instanceof AgilelynxError) throw err;
        if (isTimeout(err)) throw timedOut(method, path, timeoutMs);
        if (!isConnRefused(err)) throw notRunning('连接失败');
        if (attempt === 1) throw notRunning('连接被拒绝');
        await this.#reload(context, remaining());
        continue;
      }
      if (res.status === 401 || res.status === 403) rawTrace?.trace.close();
      if (res.status === 401 && auth) this.#invalidateWriter();
      if (res.status === 401 && auth && attempt === 0) {
        await res.arrayBuffer().catch(() => undefined);
        await this.#reload(context, remaining());
        continue;
      }
      break;
    }
    try {
      return await this.#read<T>(res!, method, path, auth, timeoutMs);
    } catch (error) {
      if (error instanceof AgilelynxError && error.code === 'local_scope_changed') this.#invalidateWriter();
      throw error;
    }
  }

  async #read<T>(r: Response, method: string, path: string, auth: boolean, timeoutMs: number): Promise<T> {
    if (r.status === 204) return undefined as T;
    let text: string;
    try {
      text = await r.text();
    } catch (err) {
      // The same timeout signal covers a body that stalls after the headers.
      if (isTimeout(err)) throw timedOut(method, path, timeoutMs);
      throw notRunning('连接中断');
    }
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

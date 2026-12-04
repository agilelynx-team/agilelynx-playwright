import { existsSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readPinnedDiscovery, type Discovery } from './discovery.js';
import { strictJson } from './strict-json.js';
import { errorFromBody, AgilelynxError, hintFor } from './errors.js';
import type { AccountContext } from './scoped-client.js';

export const captureForClient = Symbol('failure capture for a registered run');
export const CAPTURE_REF_NAME = 'agilelynx-failure-capture-ref';
export const CAPTURE_REF_TYPE = 'application/vnd.agilelynx.failure-capture-ref+json';
export const CAPTURE_ASSOCIATION_MS = 5_000;
const STAGE_MS = 2_000;
const BIND_MS = 1_000;
const MAX_STAGE_BYTES = 1_048_576;
const MAX_REPLY_BYTES = 65_536;
const MAX_REF_BYTES = 8_192;

export interface CaptureAuthorization {
  version: 1;
  captureId: string;
  origins: string[];
  expiresAt: number;
}
export interface WorkerGrant {
  runId: string;
  project: string;
  authorization: CaptureAuthorization;
}
export interface CaptureLaunch {
  captureId: string;
  launchId: string;
  runId: string;
  project: string;
  parallelIndex: number;
  workerIndex: number;
}
export interface CaptureUsage { usageId: string; expiresAt: number }
export type CaptureLaunchEvidence = { request: unknown } | { launchId: string; instanceId: string; claimId: string };
export interface CaptureAttempt {
  caseAttemptId: string;
  project: string;
  testId: string;
  retry: number;
  parallelIndex: number;
  workerIndex: number;
  status: 'failed' | 'timedOut' | 'interrupted';
  expectedStatus: 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';
}
export interface CaptureSnapshot {
  origins: readonly { origin: string; cookies: readonly object[]; localStorage: Record<string, string> }[];
  pages: readonly { pageId: string; origin: string; sessionStorage: Record<string, string> }[];
  missing: readonly { kind: string; reason: string; origin?: string; pageId?: string }[];
}
export interface CaptureRef { version: 1; runId: string; captureId: string; stageId: string; attempt: CaptureAttempt }
export interface CaptureWorker {
  active(): boolean;
  verify(deadline: number): Promise<boolean>;
  origins: readonly string[];
  stage(attempt: CaptureAttempt, snapshot: CaptureSnapshot, cleanupDeadline: number): Promise<CaptureRef | undefined>;
}
export class CaptureLaunchNotSent extends Error {}
const captureWorkers = new WeakMap<object, { capture: CaptureWorker; endpoint: string }>();
export function bindCaptureWorker(session: object, capture: CaptureWorker, endpoint: string): void {
  captureWorkers.set(session, { capture, endpoint });
}
export function failureCaptureForSession(session: object): CaptureWorker | undefined { return captureWorkers.get(session)?.capture; }
export function failureCaptureEndpoint(session: object): string | undefined { return captureWorkers.get(session)?.endpoint; }

type Dict = Record<string, unknown>;
function shape(value: unknown, ...keys: string[]): value is Dict {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function isCaptureId(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value) &&
    value !== '00000000-0000-0000-0000-000000000000';
}
export function isCaptureLabel(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && Buffer.byteLength(value) <= 256 &&
    !/[\u0000-\u001f\u007f]/.test(value);
}
const validIndex = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4_294_967_295;
const live = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > Math.floor(Date.now() / 1000);

function exactOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 512 || !/^https?:\/\//.test(value)) return false;
  try {
    const url = new URL(value);
    return url.origin === value && !url.hostname.endsWith('.');
  } catch {
    return false;
  }
}

function acceptsAuthorization(value: unknown): value is Dict & CaptureAuthorization {
  return shape(value, 'version', 'captureId', 'origins', 'expiresAt') && value.version === 1 &&
    isCaptureId(value.captureId) && live(value.expiresAt) && Array.isArray(value.origins) &&
    value.origins.length > 0 && value.origins.length <= 16 && value.origins.every(exactOrigin) &&
    new Set(value.origins).size === value.origins.length;
}
export function isWorkerGrant(value: unknown): value is Dict & WorkerGrant {
  return shape(value, 'runId', 'project', 'authorization') && isCaptureId(value.runId) &&
    isCaptureLabel(value.project) && acceptsAuthorization(value.authorization);
}
export function captureUsage(value: unknown): CaptureUsage | undefined {
  return shape(value, 'usageId', 'expiresAt') && isCaptureId(value.usageId) && live(value.expiresAt)
    ? { usageId: value.usageId, expiresAt: value.expiresAt } : undefined;
}

function validAttempt(value: unknown): value is Dict & CaptureAttempt {
  return shape(value, 'caseAttemptId', 'project', 'testId', 'retry', 'parallelIndex', 'workerIndex', 'status', 'expectedStatus') &&
    isCaptureId(value.caseAttemptId) && isCaptureLabel(value.project) && isCaptureLabel(value.testId) &&
    validIndex(value.retry) && validIndex(value.parallelIndex) && validIndex(value.workerIndex) &&
    ['failed', 'timedOut', 'interrupted'].includes(value.status as string) &&
    ['passed', 'failed', 'timedOut', 'skipped', 'interrupted'].includes(value.expectedStatus as string) &&
    value.status !== value.expectedStatus;
}

export function readCaptureRef(values: readonly { name: string; contentType: string; path?: string; body?: Buffer }[]): CaptureRef | undefined {
  const refs = values.filter(({ name }) => name === CAPTURE_REF_NAME);
  if (refs.length !== 1) return undefined;
  const ref = refs[0]!;
  if (ref.path !== undefined || ref.contentType !== CAPTURE_REF_TYPE || !ref.body || ref.body.length > MAX_REF_BYTES) return undefined;
  try {
    const value = strictJson(new TextDecoder('utf-8', { fatal: true }).decode(ref.body));
    if (!shape(value, 'version', 'runId', 'captureId', 'stageId', 'attempt') || value.version !== 1 ||
      !isCaptureId(value.runId) || !isCaptureId(value.captureId) || !isCaptureId(value.stageId) || !validAttempt(value.attempt)) return undefined;
    return { version: 1, runId: value.runId, captureId: value.captureId, stageId: value.stageId, attempt: value.attempt };
  } catch {
    return undefined;
  }
}

/** Only the existence of an empty, private marker is shared. No credentials or captured state. */
export class CaptureRunState {
  #closed = false;
  constructor(private readonly marker: string) {}
  active(): boolean {
    return !this.#closed && existsSync(dirname(this.marker)) && !existsSync(this.marker);
  }
  close(): void {
    this.#closed = true;
    try { writeFileSync(this.marker, '', { flag: 'wx', mode: 0o600 }); } catch { /* another participant or cleanup */ }
  }
}

type Locator = { port: number; token: string };
const sameLocator = (one: Locator, two: Locator): boolean => one.port === two.port && one.token === two.token;

function deadlineSignal(deadline: number): AbortSignal {
  return AbortSignal.timeout(Math.max(0, Math.ceil(deadline - performance.now())));
}

async function responseBody(response: Response): Promise<unknown> {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let raw = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_REPLY_BYTES) return undefined;
      raw += decoder.decode(next.value, { stream: true });
    }
    raw += decoder.decode();
    return raw ? strictJson(raw) : undefined;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

interface CaptureResponse { status: number; body: unknown }
export class FailureCaptureClient {
  readonly #prefix: string;
  #discovery: Discovery;

  private constructor(private readonly dir: string, private readonly state: CaptureRunState, discovery: Discovery,
    private readonly context?: AccountContext) {
    this.#discovery = discovery;
    this.#prefix = context ? `/workspaces/${context.personalWorkspaceId}` : '';
  }

  static async open(dir: string, state: CaptureRunState, locator: Locator, deadline: number,
    context?: AccountContext, expectedStamp?: string): Promise<FailureCaptureClient | undefined> {
    if (!state.active() || performance.now() >= deadline) return undefined;
    try {
      const discovery = await readPinnedDiscovery(dir, deadlineSignal(deadline));
      if (!sameLocator(discovery, locator) || (!context && expectedStamp !== undefined && discovery.stamp !== expectedStamp)) {
        state.close();
        return undefined;
      }
      if (!state.active() || performance.now() >= deadline) return undefined;
      return new FailureCaptureClient(dir, state, discovery, context);
    } catch {
      if (performance.now() < deadline) state.close();
      return undefined;
    }
  }

  get discoveryStamp(): string { return this.#discovery.stamp; }
  active(): boolean { return this.state.active(); }
  #runPath(runId: string): string { return `${this.#prefix}/runs/${runId}/failure-capture`; }

  async authorize(runId: string, grantId: string, deadline: number): Promise<CaptureAuthorization | undefined> {
    if (!isCaptureId(runId) || !isCaptureId(grantId)) return undefined;
    const cap = await this.#exchange('GET', `${this.#prefix}/failure-capture`, undefined, deadline);
    if (cap?.status !== 200 || !shape(cap.body, 'version') || cap.body.version !== 1) return undefined;
    const auth = await this.#exchange('POST', `${this.#runPath(runId)}/authorize`, JSON.stringify({ grantId }), deadline);
    if ((auth?.status === 200 || auth?.status === 201) && acceptsAuthorization(auth.body)) return auth.body;
    return undefined;
  }

  async bind(ref: CaptureRef, seq: number, endDeadline: number): Promise<void> {
    if (!validIndex(seq)) return;
    const { captureId, stageId, attempt } = ref;
    const deadline = Math.min(endDeadline, performance.now() + BIND_MS);
    await this.#exchange('PUT', `${this.#runPath(ref.runId)}/bindings/${seq}`, JSON.stringify({ captureId, stageId, attempt }), deadline);
  }

  worker(grant: WorkerGrant, usage: CaptureUsage, parallelIndex: number, workerIndex: number,
    prove?: (deadline: number) => Promise<boolean>): CaptureWorker {
    const { runId, project, authorization: { captureId, origins, expiresAt } } = grant;
    const allowed = new Set(origins);
    const active = () => this.active() && live(expiresAt) && live(usage.expiresAt);
    return {
      active, origins: [...origins],
      verify: async (deadline) => !!prove && active() && performance.now() < deadline &&
        await prove(deadline) && active() && performance.now() < deadline,
      stage: async (attempt, snapshot, cleanupDeadline) => {
        if (!Number.isFinite(cleanupDeadline)) return undefined;
        const deadline = Math.min(cleanupDeadline, performance.now() + STAGE_MS);
        if (!active() || performance.now() >= deadline || !validAttempt(attempt) ||
            attempt.project !== project || attempt.parallelIndex !== parallelIndex || attempt.workerIndex !== workerIndex) return undefined;
        if (snapshot.origins.length > 16 || snapshot.pages.length > 32 || snapshot.missing.length > 64 ||
            [...snapshot.origins, ...snapshot.pages, ...snapshot.missing].some((entry) => entry.origin !== undefined && !allowed.has(entry.origin)) ||
            new Set(snapshot.origins.map(({ origin }) => origin)).size !== snapshot.origins.length ||
            snapshot.pages.some(({ pageId }) => !isCaptureId(pageId)) ||
            new Set(snapshot.pages.map(({ pageId }) => pageId)).size !== snapshot.pages.length) return undefined;
        const body = JSON.stringify({ captureId, usageId: usage.usageId, attempt, snapshot });
        if (Buffer.byteLength(body) > MAX_STAGE_BYTES) return undefined;
        const response = await this.#exchange('PUT', `${this.#runPath(runId)}/stages/${attempt.caseAttemptId}`, body, deadline);
        if (!active() || (response?.status !== 200 && response?.status !== 201) ||
            !shape(response.body, 'stageId', 'expiresAt') || !isCaptureId(response.body.stageId) || !live(response.body.expiresAt)) return undefined;
        return { version: 1, runId, captureId, stageId: response.body.stageId, attempt };
      },
    };
  }

  async confirmUsage(profileId: string, evidence: CaptureLaunchEvidence, endpoint: string, usage: CaptureUsage,
    deadline: number): Promise<boolean> {
    const profile = `${this.#prefix}/profiles/${encodeURIComponent(profileId)}`;
    const legacy = 'request' in evidence;
    if (legacy === !!this.context) return false;
    // API2 only confirms the full original keyed request. Scoped confirmation reads the original attempt.
    const reply = legacy
      ? await this.#exchange('POST', `${profile}/start`, JSON.stringify(evidence.request), deadline, false)
      : await this.#exchange('GET', `${profile}/attempts/${evidence.launchId}`, undefined, deadline, false);
    if (reply?.status !== 200) return false;
    const outer = reply.body as Dict | null | undefined;
    const start = legacy ? outer : outer?.status === 'started' ? outer.result as Dict | null | undefined : undefined;
    if (!start || start.cdpReady !== true || start.cdpEndpoint !== endpoint ||
        (!legacy && (start.profileId !== profileId || start.instanceId !== evidence.instanceId || start.claimId !== evidence.claimId))) return false;
    const confirmed = captureUsage(start.failureCapture);
    return confirmed?.usageId === usage.usageId && confirmed.expiresAt === usage.expiresAt;
  }

  /** A real start is attempted with the supplied key, even when its response is lost. */
  async launchRequest<T>(method: string, route: string, body: unknown, deadline: number): Promise<T> {
    const raw = body === undefined ? undefined : JSON.stringify(body);
    let sent = false;
    let reply = await this.#exchange(method, route, raw, deadline, false, () => { sent = true; });
    if (!sent && method === 'POST') throw new CaptureLaunchNotSent();
    if (!reply && sent && method === 'POST' && !this.context && this.active()) {
      reply = await this.#exchange(method, route, raw, deadline, false);
    }
    if (reply && reply.status >= 200 && reply.status < 300) return reply.body as T;
    if (reply) throw errorFromBody(reply.body, reply.status);
    throw new AgilelynxError('app_timeout', '未能确认当前 Profile 的启动结果', hintFor('app_timeout'));
  }

  async #fetch(method: string, path: string, body: string | undefined, signal: AbortSignal, discovery: Discovery,
    authenticate = true): Promise<Response> {
    const headers: Record<string, string> = {};
    if (authenticate) headers.authorization = `Bearer ${discovery.token}`;
    if (authenticate && this.context && path !== '/context') headers['x-agilelynx-context'] = this.context.accountContextId;
    if (body !== undefined) headers['content-type'] = 'application/json';
    return fetch(`http://127.0.0.1:${discovery.port}/api/v1${path}`, { method, body, headers, redirect: 'error', signal });
  }

  async #proveContext(discovery: Discovery, signal: AbortSignal, checkVersion: boolean): Promise<boolean> {
    if (checkVersion) {
      const status = await this.#fetch('GET', '/status', undefined, signal, discovery, false);
      const body = await responseBody(status) as { apiVersion?: number } | undefined;
      if (!status.ok || typeof body?.apiVersion !== 'number' || body.apiVersion < 3) return false;
    }
    const reply = await this.#fetch('GET', '/context', undefined, signal, discovery);
    const body = await responseBody(reply) as Partial<AccountContext> | undefined;
    return reply.ok && !!body && body.accountContextId === this.context!.accountContextId &&
      body.accountId === this.context!.accountId && body.personalWorkspaceId === this.context!.personalWorkspaceId;
  }

  async #check(signal: AbortSignal, recover = false): Promise<boolean> {
    if (signal.aborted || !this.active()) return false;
    try {
      const current = await readPinnedDiscovery(this.dir, signal);
      const changed = !sameLocator(current, this.#discovery) || current.stamp !== this.#discovery.stamp;
      if ((!this.context && (changed || recover)) ||
          (this.context && !await this.#proveContext(current, signal, changed || recover))) {
        this.state.close();
        return false;
      }
      if (signal.aborted || !this.active()) return false;
      this.#discovery = current;
      return true;
    } catch {
      if (!signal.aborted) this.state.close();
      return false;
    }
  }

  async #exchange(method: string, path: string, body: string | undefined, deadline: number, requireNoStore = true,
    aboutToSend?: () => void): Promise<CaptureResponse | undefined> {
    if (!Number.isFinite(deadline) || performance.now() >= deadline || !this.active()) return undefined;
    const cancelled = new AbortController();
    const signal = AbortSignal.any([deadlineSignal(deadline), cancelled.signal]);
    let preserveLegacyStart = false;
    const watcher = setInterval(() => { if (!preserveLegacyStart && !this.active()) cancelled.abort(); }, 25);
    watcher.unref();
    try {
      if (!await this.#check(signal) || performance.now() >= deadline) return undefined;
      const first = this.#discovery;
      preserveLegacyStart = !this.context && !!aboutToSend;
      aboutToSend?.();
      let response = await this.#fetch(method, path, body, signal, first);
      if (response.status === 401) {
        if (!this.context) {
          this.state.close();
          void response.body?.cancel().catch(() => undefined);
          if (preserveLegacyStart && performance.now() < deadline) {
            return { status: 401, body: { error: { code: 'unauthorized', message: '应用拒绝了本地 API 鉴权' } } };
          }
          return undefined;
        }
        void response.body?.cancel().catch(() => undefined);
        if (!await this.#check(signal, true) || performance.now() >= deadline) return undefined;
        response = await this.#fetch(method, path, body, signal, this.#discovery);
        if (response.status === 401) this.state.close();
      }
      const result = await responseBody(response);
      if (response.status === 403 && (result as { error?: { code?: string } } | undefined)?.error?.code === 'local_scope_changed') {
        this.state.close();
      }
      const verified = await this.#check(signal);
      if (performance.now() >= deadline || signal.aborted) return undefined;
      if (!verified) {
        if (!preserveLegacyStart || !result || typeof result !== 'object' || Array.isArray(result)) return undefined;
        const { failureCapture: _removed, ...start } = result as Dict;
        return { status: response.status, body: start };
      }
      if (requireNoStore && response.ok && response.headers.get('cache-control') !== 'no-store') return undefined;
      return { status: response.status, body: result };
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code;
      if (!signal.aborted && (code === 'ECONNREFUSED' || (error instanceof AgilelynxError && error.code === 'app_not_running'))) this.state.close();
      return undefined;
    } finally {
      clearInterval(watcher);
    }
  }
}

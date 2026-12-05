import type { Signal } from './client.js';
import { readPinnedDiscovery, type Discovery } from './discovery.js';
import { isUuid } from './env-spec.js';
import { connectionLost, MAX_FILE_SOURCE_BYTES, responseBody } from './failure-capture.js';
import type { AccountContext } from './scoped-client.js';

export const rawTraceForClient = Symbol('independent native Trace reporter');
export const RAW_TRACE_FILE_MS = 2_000;
const PROBE_MS = 500;
const PUT_MS = 1_000;
const SIGNAL_PIN_MS = 25;
const RAW_TRACE_VERSION = 'raw-trace-source-v1';
const CAPABILITY = '/raw-trace-sources';
const index = (value: number) => Number.isInteger(value) && value >= 0 && value <= 0x7fff_ffff;
const label = (value: string, min: number, max: number) => typeof value === 'string' &&
  Buffer.byteLength(value) >= min && Buffer.byteLength(value) <= max && !/\p{Cc}|\p{Cs}/u.test(value);
const version = (value: string): boolean => {
  if (typeof value !== 'string' || value.length > 64) return false;
  const parts = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?![\s\S])/.exec(value);
  return !!parts && parts.slice(1, 4).every(part => Number(part) <= 0xffff_ffff) &&
    (!parts[4] || parts[4].split('.').every(part => !/^0\d+$/.test(part)));
};
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (body: unknown, key: string, expected: unknown): boolean =>
  record(body) && Object.keys(body).length === 1 && body[key] === expected;

export interface RawTraceAttempt {
  testId: string;
  project: string;
  retry: number;
  parallelIndex: number;
  workerIndex: number;
  status: string;
  expectedStatus: string;
}

export function rawTraceAttempt(attempt: RawTraceAttempt): RawTraceAttempt | undefined {
  const { testId, project, retry, parallelIndex, workerIndex, status, expectedStatus } = attempt;
  if (label(testId, 1, 512) && label(project, 0, 256) && index(retry) && index(parallelIndex) && index(workerIndex) &&
      ['failed', 'timedOut', 'interrupted'].includes(status) &&
      ['passed', 'failed', 'timedOut', 'skipped', 'interrupted'].includes(expectedStatus) && status !== expectedStatus)
    return { testId, project, retry, parallelIndex, workerIndex, status, expectedStatus };
  return undefined;
}

type Locator = Pick<Discovery, 'port' | 'token'>;
type Digest = { bytes: number; sha256: string; playwrightVersion: string };
const sameLocator = (a: Locator, b: Locator): boolean => a.port === b.port && a.token === b.token;
const sameContext = (a: AccountContext | undefined, b: unknown): boolean =>
  a === undefined ? b === undefined : record(b) && a.accountContextId === b.accountContextId &&
    a.personalWorkspaceId === b.personalWorkspaceId && a.accountId === b.accountId;

export type RawTraceSignalBatch = {
  trace: RawTraceClient;
  workers: ReadonlyMap<number, number>;
  sent: Set<number>;
  cancel?: AbortSignal;
  beforeDeadline?: () => boolean;
};

/** The ordinary client may retry its original body, but never carries the extension across a reload. */
export async function rawTraceSignalBody(signals: readonly Signal[], batch: RawTraceSignalBatch,
  locator: Locator, context: AccountContext | undefined, retry: boolean): Promise<{ signals: readonly Signal[] }> {
  batch.sent.clear();
  if (retry) batch.trace.close();
  if (batch.beforeDeadline?.() === false || !await batch.trace.canDecorate(locator, context, batch.cancel) ||
      batch.beforeDeadline?.() === false) return { signals };
  return { signals: signals.map(signal => {
    const workerIndex = batch.workers.get(signal.seq);
    if (workerIndex === undefined || !index(workerIndex)) return signal;
    batch.sent.add(signal.seq);
    return { ...signal, workerIndex };
  }) };
}

/** The original writer, origin and context are immutable throughout a declaration. */
export class RawTraceClient {
  readonly #dir: string;
  readonly #locator: Locator;
  readonly #runId: string;
  readonly #context?: AccountContext;
  readonly #abort = new AbortController();
  readonly #lifetime: AbortSignal;
  #pin?: Discovery;
  #started = false;
  #ready = false;

  constructor(dir: string, locator: Locator, runId: string, context?: AccountContext, writer?: AbortSignal) {
    this.#dir = dir;
    this.#locator = locator;
    this.#runId = runId;
    this.#context = context;
    this.#lifetime = writer ? AbortSignal.any([this.#abort.signal, writer]) : this.#abort.signal;
  }

  get ready(): boolean { return this.#ready && !this.#lifetime.aborted; }
  async canDecorate(locator: Locator, context: AccountContext | undefined, cancel?: AbortSignal): Promise<boolean> {
    if (!this.ready || !this.#pin) return false;
    if (!sameLocator(this.#locator, locator) || !sameContext(this.#context, context)) { this.close(); return false; }
    const timeout = AbortSignal.timeout(SIGNAL_PIN_MS);
    const signal = AbortSignal.any(cancel ? [this.#lifetime, timeout, cancel] : [this.#lifetime, timeout]);
    return await this.#checkPin(signal) && !signal.aborted;
  }
  close(): void { this.#abort.abort(); }

  async probe(cancel: AbortSignal): Promise<boolean> {
    if (!isUuid(this.#runId)) return false;
    const deadline = performance.now() + PROBE_MS;
    const signal = AbortSignal.any([cancel, this.#lifetime, AbortSignal.timeout(PROBE_MS)]);
    if (this.#started) return this.ready && await this.#checkPin(signal);
    this.#started = true;
    try {
      this.#pin = await readPinnedDiscovery(this.#dir, signal);
      if (!sameLocator(this.#locator, this.#pin)) return false;
      const reply = await this.#fetch('GET', this.#prefix() + CAPABILITY, undefined, signal);
      if (reply.status !== 200 || !exact(reply.body, 'version', RAW_TRACE_VERSION) ||
          !await this.#checkPin(signal) || signal.aborted || performance.now() >= deadline) return false;
      this.#ready = true;
      return true;
    } catch { return false; }
    finally { if (!this.#ready) this.close(); }
  }

  async register(attempt: RawTraceAttempt, seq: number, digest: Digest, deadline: number, cancel: AbortSignal): Promise<boolean> {
    const original = rawTraceAttempt(attempt);
    const { bytes, sha256, playwrightVersion } = digest;
    if (!this.ready || !original || !Number.isInteger(seq) || seq < 0 || seq > 0xffff_ffff ||
        !Number.isInteger(bytes) || bytes < 1 || bytes > MAX_FILE_SOURCE_BYTES ||
        !/^[0-9a-f]{64}$/.test(sha256) || !version(playwrightVersion)) return false;
    const body = JSON.stringify({ ...original, producer: 'playwright-test-native', playwrightVersion, bytes, sha256 });
    if (Buffer.byteLength(body) > 4096) return false;
    const path = `${this.#prefix()}/runs/${this.#runId}${CAPABILITY}/${seq}`;
    for (let i = 0; i < 2; i++) {
      const remaining = Math.floor(deadline - performance.now());
      if (!this.ready || cancel.aborted || !Number.isFinite(remaining) || remaining <= 0) return false;
      const timer = AbortSignal.timeout(Math.min(PUT_MS, remaining));
      const signal = AbortSignal.any([timer, cancel, this.#lifetime]);
      let sent = false;
      try {
        if (!await this.#checkPin(signal)) return false;
        if (this.#context && i !== 0) {
          const current = await this.#fetch('GET', '/context', undefined, signal, false);
          if (current.status !== 200 || !sameContext(this.#context, current.body)) { this.close(); return false; }
          if (!await this.#checkPin(signal)) return false;
        }
        if (signal.aborted || performance.now() >= deadline) return false;
        sent = true;
        const reply = await this.#fetch('PUT', path, body, signal);
        if (signal.aborted || performance.now() >= deadline) { this.close(); return false; }
        if (!await this.#checkPin(signal)) return false;
        if (signal.aborted || performance.now() >= deadline) { this.close(); return false; }
        if (reply.status === 200 || reply.status === 201) return exact(reply.body, 'signalSeq', seq);
        const code = record(reply.body) && record(reply.body.error) ? reply.body.error.code : undefined;
        if (reply.status === 401 || reply.status === 403 || code === 'shutting_down' ||
            (reply.status === 404 && code !== 'run_not_found' && code !== 'raw_trace_signal_missing')) this.close();
        if (reply.status !== 503 || code !== 'raw_trace_source_unavailable') return false;
      } catch (error) {
        if (cancel.aborted || this.#lifetime.aborted || !sent) return false;
        if (performance.now() >= deadline) { this.close(); return false; }
        if (!timer.aborted && !connectionLost(error) && !(error instanceof Error && error.name === 'TimeoutError')) return false;
      }
    }
    return false;
  }

  #prefix(): string { return this.#context ? `/workspaces/${this.#context.personalWorkspaceId}` : ''; }

  async #checkPin(signal: AbortSignal): Promise<boolean> {
    try {
      const current = await readPinnedDiscovery(this.#dir, signal);
      if (current.stamp === this.#pin?.stamp && sameLocator(this.#locator, current)) return true;
    } catch { if (signal.aborted) return false; }
    this.close();
    return false;
  }

  async #fetch(method: 'GET' | 'PUT', path: string, body: string | undefined, signal: AbortSignal, scoped = true) {
    signal.throwIfAborted();
    const headers: Record<string, string> = { authorization: `Bearer ${this.#locator.token}` };
    if (scoped && this.#context) headers['x-agilelynx-context'] = this.#context.accountContextId;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`http://127.0.0.1:${this.#locator.port}/api/v1${path}`,
      { method, headers, body, signal, cache: 'no-store', redirect: 'error' });
    let value: unknown;
    try { value = await responseBody(response, 4096); }
    catch (error) {
      if (signal.aborted || connectionLost(error)) throw error;
    }
    return { status: response.status, body: value };
  }
}

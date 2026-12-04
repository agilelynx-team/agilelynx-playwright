import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { BrowserContext, Page, TestInfo } from '@playwright/test';
import { createFailureAttemptCapture, type AttemptPage, type PageRead } from './failure-attempt.js';
import { CAPTURE_REF_NAME, CAPTURE_REF_TYPE, failureCaptureEndpoint, failureCaptureForSession, isCaptureLabel,
  type CaptureSnapshot } from './failure-capture.js';
import type { WorkerSession } from './session.js';
import { webOrigin } from './storage.js';
import { associateFileSourceStage } from './file-source-worker.js';

const CLEANUP_RESERVE_MS = 5_000;
const SAMPLE_MS = 1_500;
const UNLIMITED_PLAYWRIGHT_DEADLINE = 2_147_483_647;
const MAX_PAGES = 32;

interface Socket {
  on(event: 'open' | 'close' | 'error', listener: () => void): void;
  on(event: 'message', listener: (data: Buffer) => void): void;
  send(data: string): void;
  terminate(): void;
}
interface TrustedPeer {
  now: () => number;
  socket: new (url: string, options: { maxPayload: number; followRedirects: boolean; perMessageDeflate: boolean }) => Socket;
}

let peer: TrustedPeer | null | undefined;
function trustedPeer(): TrustedPeer | undefined {
  if (peer !== undefined) return peer ?? undefined;
  peer = null;
  try {
    // Use the same installation and clock as the worker's active timeout slot. Unknown releases skip sampling.
    const load = createRequire(import.meta.url);
    const test = createRequire(load.resolve('@playwright/test/package.json'));
    const playwright = test.resolve('playwright/package.json');
    if (!/^1\.64\.[01]$/.test(test(playwright).version)) return undefined;
    const requirePeer = createRequire(playwright);
    const now = requirePeer('playwright-core/lib/coreBundle').iso?.monotonicTime;
    const socket = requirePeer('playwright-core/lib/utilsBundle').ws;
    if (typeof now === 'function' && typeof socket === 'function') peer = { now, socket };
  } catch { /* no verified clock or transport */ }
  return peer ?? undefined;
}

export function liveCaptureDeadline(info: object, playwrightNow: () => number, localNow = performance.now()): number | undefined {
  try {
    const deadline = (info as { _deadline?: () => { deadline: number; timeout: number } })._deadline?.();
    if (!deadline || !Number.isFinite(deadline.deadline) || deadline.deadline >= UNLIMITED_PLAYWRIGHT_DEADLINE ||
        !Number.isFinite(deadline.timeout) || deadline.timeout <= 0) return undefined;
    const remaining = deadline.deadline - playwrightNow();
    if (!Number.isFinite(remaining) || remaining <= CLEANUP_RESERVE_MS || remaining > deadline.timeout + 5) return undefined;
    return localNow + remaining - CLEANUP_RESERVE_MS;
  } catch {
    return undefined;
  }
}

// CDP storage replies use a separate peer connection, so Playwright's instrumented send never receives them.
async function socketFor(endpoint: string, runtime: TrustedPeer, signal: AbortSignal): Promise<Socket> {
  const match = /^(?:http|ws):\/\/127\.0\.0\.1:([1-9][0-9]{0,4})(?:\/devtools\/browser\/[a-f0-9-]+)?$/i.exec(endpoint);
  if (!match || Number(match[1]) > 65535) throw new Error('Missing owned CDP endpoint');
  const address = `127.0.0.1:${match[1]}`;
  const response = await fetch(`http://${address}/json/version`, { signal, redirect: 'error' });
  const { webSocketDebuggerUrl: url } = await response.json() as { webSocketDebuggerUrl?: string };
  const prefix = `ws://${address}/devtools/browser/`;
  if (!response.ok || typeof url !== 'string' || !url.startsWith(prefix) || !/^[a-f0-9-]{36}$/i.test(url.slice(prefix.length)) ||
      (endpoint.startsWith('ws:') && url !== endpoint)) throw new Error('Unexpected CDP endpoint');
  signal.throwIfAborted();
  const socket = new runtime.socket(url, { maxPayload: 256 * 1024, followRedirects: false, perMessageDeflate: false });
  const abort = () => socket.terminate();
  signal.addEventListener('abort', abort, { once: true });
  socket.on('close', () => signal.removeEventListener('abort', abort));
  await new Promise<void>((resolve, reject) => {
    const disconnected = () => reject(new Error('CDP connection closed'));
    socket.on('open', resolve);
    socket.on('error', disconnected);
    socket.on('close', disconnected);
  });
  return socket;
}

type Frame = { id?: string; loaderId?: string; url?: string; securityOrigin?: string; unreachableUrl?: string };
type World = { id: number; uniqueId?: string; name: string; auxData?: { frameId?: string } };
type Packet = { id?: number; result?: unknown; error?: unknown; method?: string; sessionId?: string; params?: { context?: World } };
function wire(socket: Socket, signal: AbortSignal) {
  let counter = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const worlds = new Map<number, World>();
  const ended = () => {
    for (const { reject } of pending.values()) reject(new Error('CDP connection closed'));
    pending.clear();
  };
  socket.on('close', ended);
  socket.on('error', ended);
  socket.on('message', (data) => {
    try {
      const packet = JSON.parse(data.toString('utf8')) as Packet;
      if (packet.method === 'Runtime.executionContextCreated' && packet.params?.context)
        worlds.set(packet.params.context.id, packet.params.context);
      if (packet.id !== undefined) {
        const promise = pending.get(packet.id);
        if (!promise) return;
        pending.delete(packet.id);
        if (packet.error !== undefined) promise.reject(new Error('CDP command failed'));
        else promise.resolve(packet.result);
      }
    } catch { socket.terminate(); }
  });
  return {
    worlds,
    send<T>(method: string, params: object = {}, sessionId?: string): Promise<T> {
      signal.throwIfAborted();
      const id = ++counter;
      return new Promise<unknown>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try { socket.send(JSON.stringify({ id, method, params, sessionId })); }
        catch { pending.delete(id); reject(new Error('CDP connection closed')); }
      }) as Promise<T>;
    },
  };
}

function validDocument(frame: Frame | undefined, origin: string): frame is Frame & { id: string; loaderId: string } {
  return !!frame && typeof frame.id === 'string' && !!frame.id && typeof frame.loaderId === 'string' && !!frame.loaderId &&
    typeof frame.url === 'string' && webOrigin(frame.url) === origin && frame.securityOrigin === origin && !frame.unreachableUrl;
}

function expression(origin: string, maxEntries: number, maxBytes: number): string {
  // This runs only in a newly created isolated world, after native top-level origin and loader checks.
  return `(${function collect(allowed: string, maxEntries: number, maxBytes: number) {
    if (location.origin !== allowed || window !== top) return { kind: 'origin_changed' };
    const encoder = new TextEncoder();
    const entries = (store: Storage) => {
      if (store.length > maxEntries) return undefined;
      const out: { key: string; value: string }[] = [];
      let bytes = 0;
      for (let index = 0; index < store.length; index++) {
        const key = store.key(index);
        const value = key === null ? null : store.getItem(key);
        if (key === null || value === null || key.length > 1024 || value.length > 16_384 ||
            /[\uD800-\uDFFF]/u.test(key) || /[\uD800-\uDFFF]/u.test(value)) return undefined;
        bytes += encoder.encode(key).length + encoder.encode(value).length;
        if (bytes > maxBytes) return undefined;
        out.push({ key, value });
      }
      return out;
    };
    const session = entries(sessionStorage);
    if (!session) return { kind: 'limit' };
    let local;
    try { local = entries(localStorage); } catch { /* leave this origin incomplete */ }
    return { kind: 'read', origin: allowed, entries: session, local };
  }})(${JSON.stringify(origin)},${maxEntries},${maxBytes})`;
}

async function readPage(page: Page, endpoint: string, runtime: TrustedPeer, origin: string,
  maxEntries: number, maxBytes: number, signal: AbortSignal, verify: () => Promise<boolean>, active: () => boolean): Promise<PageRead> {
  signal.throwIfAborted();
  const metadata = await page.context().newCDPSession(page);
  let target: { targetInfo?: { type?: string; targetId?: string } };
  try {
    signal.throwIfAborted();
    target = await metadata.send('Target.getTargetInfo');
  } finally {
    void metadata.detach().catch(() => undefined);
  }
  const targetId = target.targetInfo?.targetId;
  if (target.targetInfo?.type !== 'page' || typeof targetId !== 'string' || !/^[a-f0-9]{32}$/i.test(targetId))
    return { kind: 'read_failed' };
  const socket = await socketFor(endpoint, runtime, signal);
  try {
    const cdp = wire(socket, signal);
    const { sessionId } = await cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
    const document = async () => (await cdp.send<{ frameTree?: { frame?: Frame } }>('Page.getFrameTree', {}, sessionId)).frameTree?.frame;
    const first = await document();
    if (!validDocument(first, origin)) return { kind: 'origin_changed' };
    const sameDocument = (frame: Frame | undefined) => validDocument(frame, origin) && frame.id === first.id && frame.loaderId === first.loaderId;
    await cdp.send('Runtime.enable', {}, sessionId);
    const worldName = `agilelynx-capture-${randomUUID()}`;
    const { executionContextId } = await cdp.send<{ executionContextId: number }>('Page.createIsolatedWorld',
      { frameId: first.id, worldName }, sessionId);
    const world = cdp.worlds.get(executionContextId);
    if (!world?.uniqueId || world.name !== worldName || world.auxData?.frameId !== first.id ||
        !sameDocument(await document()) || !await verify() || !active())
      return { kind: 'origin_changed' };
    const sampled = await cdp.send<{ result?: { value?: PageRead }; exceptionDetails?: unknown }>('Runtime.evaluate', {
      expression: expression(origin, maxEntries, maxBytes), uniqueContextId: world.uniqueId, returnByValue: true, silent: true,
    }, sessionId);
    if (!sameDocument(await document()) || page.isClosed() || !active()) return { kind: 'origin_changed' };
    return sampled.exceptionDetails || !sampled.result?.value ? { kind: 'read_failed' } : sampled.result.value;
  } finally {
    socket.terminate();
  }
}

const attempts = new WeakMap<TestInfo, { finish(): Promise<void>; close(): void }>();
export function beginLiveCapture(context: BrowserContext, session: WorkerSession, info: TestInfo): void {
  const writer = failureCaptureForSession(session);
  const endpoint = failureCaptureEndpoint(session);
  if (!writer?.active() || !endpoint || !isCaptureLabel(info.testId) || !isCaptureLabel(info.project.name)) return;
  const runtime = trustedPeer();
  if (!runtime) return;
  const original = context.newPage;
  const initial = new Set(context.pages());
  const owned = new Map<Page, { id: string; popup: (page: Page) => void }>();
  let frozen = false;
  let attempted = false;
  const remember = (page: Page) => {
    if (frozen || owned.has(page) || initial.has(page) || page.context() !== context) return;
    const popup = (child: Page) => remember(child);
    owned.set(page, { id: randomUUID(), popup });
    page.on('popup', popup);
  };
  const newPage = async () => {
    const page = await original.call(context);
    remember(page);
    return page;
  };
  context.newPage = newPage;
  attempts.set(info, {
    async finish() {
      const status = info.status;
      if (attempted || status === info.expectedStatus || !status || status === 'passed' || status === 'skipped') return;
      attempted = true;
      frozen = true;
      const cleanupDeadline = liveCaptureDeadline(info, runtime.now);
      if (!cleanupDeadline || !writer.active() || !session.browser.isConnected()) return;
      const sampleUntil = Math.min(cleanupDeadline, performance.now() + SAMPLE_MS);
      if (!await writer.verify(sampleUntil)) return;
      const timeoutMs = Math.floor(sampleUntil - performance.now());
      if (timeoutMs <= 0) return;
      const capture = createFailureAttemptCapture({ origins: writer.origins, maxPages: MAX_PAGES, maxEntries: 256, maxBytes: 24_576, timeoutMs });
      let lastProof = Promise.resolve();
      const verifyPage = () => {
        const proof = lastProof.then(() => writer.verify(sampleUntil));
        lastProof = proof.then(() => undefined, () => undefined);
        return proof;
      };
      const pages: AttemptPage[] = [...owned].map(([page, proof]) => ({ id: proof.id, url: () => page.url(),
        isClosed: () => page.isClosed(), read: (origin, limits, signal) =>
          readPage(page, endpoint, runtime, origin, limits.maxEntries, limits.maxBytes, signal,
            verifyPage, () => writer.active() && performance.now() < sampleUntil) }));
      const sample = await capture({ status, expectedStatus: info.expectedStatus }, pages);
      if (sample.kind === 'skipped') return;
      const evidence: { origins: CaptureSnapshot['origins'][number][]; pages: CaptureSnapshot['pages'][number][];
        missing: CaptureSnapshot['missing'][number][] } = { origins: [], pages: [], missing: [] };
      if (sample.kind === 'unavailable') {
        evidence.missing.push({ kind: 'identity', reason: sample.reason === 'no_pages' ? 'noPageBinding' :
          sample.reason === 'timedOut' ? 'timeout' : sample.reason === 'page_limit' ? 'limit' : 'notAvailable' });
      } else {
        const origins = new Set<string>();
        const missing = { closed: 'pageClosed', outside_origin: 'originChanged', origin_changed: 'originChanged',
          limit: 'limit', read_failed: 'notAvailable', timeout: 'timeout' } as const;
        for (const page of sample.pages) {
          if (page.kind !== 'read') {
            evidence.missing.push({ kind: 'sessionStorage', reason: missing[page.kind] });
            continue;
          }
          const storage = (entries: { key: string; value: string }[]) => Object.fromEntries(entries.map(({ key, value }) => [key, value]));
          evidence.pages.push({ pageId: page.id, origin: page.origin, sessionStorage: storage(page.entries) });
          if (!origins.has(page.origin)) {
            origins.add(page.origin);
            evidence.missing.push({ kind: 'cookies', reason: 'unsupportedCookieScope', origin: page.origin });
          }
          if (page.local && !evidence.origins.some(({ origin }) => origin === page.origin))
            evidence.origins.push({ origin: page.origin, cookies: [], localStorage: storage(page.local) });
        }
        for (const origin of origins) if (!evidence.origins.some((item) => item.origin === origin))
          evidence.missing.push({ kind: 'localStorage', reason: 'notAvailable', origin });
      }
      const stillAvailable = liveCaptureDeadline(info, runtime.now);
      if (!stillAvailable || info.status !== status || !session.browser.isConnected()) return;
      const ref = await writer.stage({ caseAttemptId: randomUUID(), project: info.project.name, testId: info.testId,
        retry: info.retry, parallelIndex: info.parallelIndex, workerIndex: info.workerIndex, status, expectedStatus: info.expectedStatus },
      evidence, Math.min(cleanupDeadline, stillAvailable));
      if (ref && writer.active() && info.status === status && liveCaptureDeadline(info, runtime.now)) {
        await info.attach(CAPTURE_REF_NAME, { contentType: CAPTURE_REF_TYPE, body: JSON.stringify(ref) });
        if (writer.fileState) associateFileSourceStage(info, ref, Math.min(cleanupDeadline, stillAvailable));
      }
    },
    close() {
      frozen = true;
      if (context.newPage === newPage) context.newPage = original;
      for (const [page, { popup }] of owned) page.off('popup', popup);
    },
  });
}

export async function captureBeforeClose(info: TestInfo, contextDone = false): Promise<void> {
  const attempt = attempts.get(info);
  if (!attempt) return;
  try { await attempt.finish(); }
  catch { /* capture never replaces a Playwright outcome */ }
  finally {
    if (contextDone) {
      attempts.delete(info);
      try { attempt.close(); } catch { /* preserve normal teardown */ }
    }
  }
}

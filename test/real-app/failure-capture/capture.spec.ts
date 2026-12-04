import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, realpath, rmdir } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, type WorkerSession, type TestInfo } from '@agilelynx/playwright';

const record = (data: object) => appendFileSync(process.env.M3_OBSERVATIONS!, JSON.stringify(data) + '\n', { mode: 0o600 });
const fingerprint = (value: unknown) => typeof value === 'string' ? createHash('sha256').update(value).digest('hex') : null;
const actualFetch = globalThis.fetch;
const initialStarts = new Map<string, { request: string; endpoint?: string; profile?: string; worker?: number;
  instance?: string; claim?: string }>();
async function takeStartGate(path: string, signal?: AbortSignal | null) {
  for (;;) {
    signal?.throwIfAborted();
    try { await mkdir(path, { mode: 0o700 }); return; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await delay(15, undefined, { signal: signal ?? undefined });
  }
}
// Observe the installed package's requests in memory. The fixed App receives the original request unchanged.
globalThis.fetch = async (input, init) => {
  if (typeof input !== 'string' || !input.startsWith(process.env.M3_APP_ORIGIN! + '/api/v1/')) return actualFetch(input, init);
  const attemptRoute = new URL(input).pathname.match(/\/profiles\/([^/]+)\/attempts\/([^/]+)$/);
  if (init?.method === 'GET' && attemptRoute) {
    const prior = initialStarts.get(attemptRoute[2]!);
    const result = await actualFetch(input, init);
    if (prior) {
      const reply = await result.clone().json();
      const usageFingerprint = fingerprint(reply.result?.failureCapture?.usageId);
      record({ type: 'confirmation', worker: prior.worker, status: result.status, hasUsage: usageFingerprint !== null,
        usageFingerprint, exact: init.body === undefined && prior.profile === attemptRoute[1] &&
          prior.profile === reply.result?.profileId && prior.instance === reply.result?.instanceId && prior.claim === reply.result?.claimId,
        sameEndpoint: prior.endpoint === reply.result?.cdpEndpoint });
    }
    return result;
  }
  if (init?.method === 'POST' && input.endsWith('/start') && typeof init.body === 'string') {
    const start = JSON.parse(init.body);
    const launchId = start.failureCapture?.launchId;
    const prior = launchId && initialStarts.get(launchId);
    const gate = launchId && !prior ? process.env.M3_START_GATE : undefined;
    if (launchId && !prior) initialStarts.set(launchId, { request: init.body });
    if (gate) await takeStartGate(gate, init.signal);
    try {
      const sentAt = performance.timeOrigin + performance.now();
      const result = await actualFetch(input, init);
      const headersAt = performance.timeOrigin + performance.now();
      const reply = await result.clone().json();
      const usageFingerprint = fingerprint(reply.failureCapture?.usageId);
      const hasUsage = usageFingerprint !== null;
      if (prior) {
        record({ type: 'confirmation', worker: start.failureCapture.workerIndex, status: result.status, hasUsage, usageFingerprint,
          exact: prior.request === init.body, sameEndpoint: prior.endpoint === reply.cdpEndpoint });
        return result;
      }
      if (launchId) Object.assign(initialStarts.get(launchId)!, {
        endpoint: reply.cdpEndpoint, profile: reply.profileId, worker: start.failureCapture.workerIndex,
        instance: reply.instanceId, claim: reply.claimId,
      });
      record({ type: 'start', pid: process.pid, hasExtension: Object.hasOwn(start, 'failureCapture'), hasLaunch: !!launchId,
        hasUsage, usageFingerprint, endpoint: reply.cdpEndpoint,
        slot: start.failureCapture?.parallelIndex, worker: start.failureCapture?.workerIndex, status: result.status,
        sentAt, headersAt });
      return result;
    } finally { if (gate) await rmdir(gate); }
  }
  const result = await actualFetch(input, init);
  if (init?.method === 'PUT' && /\/failure-capture\/stages\/[^/]+$/.test(input) && typeof init.body === 'string') {
    const { attempt, snapshot } = JSON.parse(init.body);
    const allowed = process.env.M3_ALLOWED!;
    const controlled = (value: unknown) => typeof value === 'string' && /^[a-z]+:m3-[a-z]+-[a-f0-9-]{36}$/.test(value);
    const values = snapshot.pages.map((page: { sessionStorage: Record<string, unknown> }) => page.sessionStorage.m3_view);
    record({ type: 'stage', status: result.status, attempt,
      pages: values.map((value: unknown) => ({ label: controlled(value) ? String(value).split(':')[0] : 'invalid', digest: fingerprint(value) })),
      distinct: new Set(values).size === values.length,
      exact: [...snapshot.pages, ...snapshot.origins, ...snapshot.missing].every((item) => !item.origin || item.origin === allowed),
      shared: snapshot.origins.length === 1 && controlled(snapshot.origins[0].localStorage.m3_local),
      origins: snapshot.origins.length,
      localDigest: snapshot.origins.length === 1 ? fingerprint(snapshot.origins[0].localStorage.m3_local) : null,
      nativeCookieMissing: snapshot.missing.some(({ kind, reason }) => kind === 'cookies' && reason === 'unsupportedCookieScope'),
      cookieValues: snapshot.origins.flatMap(({ cookies }) => cookies).length,
      missing: snapshot.missing.map(({ reason }) => reason),
    });
  }
  return result;
};

async function witness(session: WorkerSession, info: TestInfo) {
  expect(session.mode).toBe('agilelynx');
  expect(session.kernelBuild).toBe(0);
  expect(session.browser.version()).toBe('152.0.7977.140');
  const cdp = await session.browser.newBrowserCDPSession();
  try {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    const processes = processInfo.filter(({ type }) => type === 'browser');
    expect(processes).toHaveLength(1);
    const pid = processes[0]!.id;
    const observed = execFileSync(process.env.M3_WITNESS!, [process.env.M3_HOST_PID!, String(pid)], { encoding: 'utf8' });
    expect(observed === `${pid}\0${await realpath(process.env.M3_KERNEL!)}\0`).toBe(true);
    expect(Object.hasOwn(process.env, 'AGILELYNX_FAILURE_CAPTURE_GRANT')).toBe(false);
    record({ type: 'case', title: info.title, testId: info.testId, retry: info.retry, worker: info.workerIndex,
      slot: info.parallelIndex, profileId: session.profileId, browserPid: pid });
  } finally { await cdp.detach(); }
}

const attemptPath = (info: TestInfo) => `?attempt=${process.env.M3_PHASE}-${info.workerIndex}-${info.retry}`;

if (process.env.M3_CONTROL_RELEASE) {
  test('original failed test after capture authority changes', async ({ page, agilelynxSession }, info) => {
    await witness(agilelynxSession, info);
    await page.goto(`${process.env.M3_ALLOWED}/main${attemptPath(info)}`);
    await expect(page.locator('html')).toHaveAttribute('data-witness', 'ready');
    const [start] = initialStarts.entries();
    expect(initialStarts.size).toBe(1);
    const [attemptId, original] = start;
    const { captureId } = JSON.parse(original.request).failureCapture;
    record({ type: 'control-ready', run: agilelynxSession.runId, profile: agilelynxSession.profileId, attemptId, captureId,
      ...(process.env.M3_CONTROL_MODE === 'claim-stopped' ? { originalStart: original.request } : {}) });
    await expect.poll(async () => access(process.env.M3_CONTROL_RELEASE!).then(() => true, () => false),
      { timeout: 20_000 }).toBe(true);
    throw Error('M3 original authority-change sentinel');
  });
} else {
  test('authorized popup and successful retry', async ({ page, agilelynxSession }, info) => {
    await witness(agilelynxSession, info);
    await page.goto(`${process.env.M3_ALLOWED}/main${attemptPath(info)}`);
    await expect(page).toHaveTitle('main');
    await expect(page.locator('html')).toHaveAttribute('data-witness', 'ready');
    const popped = page.waitForEvent('popup');
    await page.evaluate(() => { window.open('/sibling' + location.search, '_blank'); });
    const sibling = await popped;
    await expect(sibling).toHaveTitle('sibling');
    await expect(sibling.locator('html')).toHaveAttribute('data-witness', 'ready');
    if (info.retry === 0) throw Error('M3 original retry sentinel');
  });

  test('context failure with foreign and closed pages', async ({ context, agilelynxSession }, info) => {
    await witness(agilelynxSession, info);
    const owned = await context.newPage();
    await owned.goto(`${process.env.M3_ALLOWED}/context${attemptPath(info)}`);
    await expect(owned.locator('html')).toHaveAttribute('data-witness', 'ready');
    const foreign = await context.newPage();
    await foreign.goto(`${process.env.M3_FOREIGN}/foreign${attemptPath(info)}`);
    await expect(foreign.locator('html')).toHaveAttribute('data-witness', 'ready');
    const closed = await context.newPage();
    await closed.goto(`${process.env.M3_ALLOWED}/closed${attemptPath(info)}`);
    await expect(closed.locator('html')).toHaveAttribute('data-witness', 'ready');
    await closed.close();
    throw Error('M3 original context sentinel');
  });
}

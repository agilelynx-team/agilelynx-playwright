import { afterEach, expect, it, vi } from 'vitest';
import { createFailureAttemptCapture, type AttemptPage } from '../../src/failure-attempt.js';

const permitted = 'https://app.example.test:8443';
const limits = { timeoutMs: 40, maxPages: 4, maxEntries: 3, maxBytes: 64 };
const failure = { status: 'failed', expectedStatus: 'passed' } as const;
const makeCapture = (origins = [permitted]) => createFailureAttemptCapture({ origins, ...limits });

function page(id: string, origin = permitted, value = id) {
  return {
    id, url: vi.fn(() => origin + '/work'), isClosed: vi.fn(() => false),
    read: vi.fn<AttemptPage['read']>().mockResolvedValue({ kind: 'read', origin, entries: [{ key: 'state', value }] }),
  };
}

afterEach(() => vi.useRealTimers());

it('does not touch any browser page without exact run authorization and an unexpected failure', async () => {
  const p = page('p');
  await expect(makeCapture([])(failure, [p])).resolves.toEqual({ kind: 'skipped' });
  await expect(makeCapture()({ status: 'failed', expectedStatus: 'failed' }, [p])).resolves.toEqual({ kind: 'skipped' });
  await expect(makeCapture()({ status: 'passed', expectedStatus: 'failed' }, [p])).resolves.toEqual({ kind: 'skipped' });
  await expect(makeCapture()({ status: 'timedOut', expectedStatus: 'passed' }, [p]))
    .resolves.toEqual({ kind: 'unavailable', reason: 'timedOut' });
  expect(p.url).not.toHaveBeenCalled();
  expect(p.read).not.toHaveBeenCalled();
});

it('retains separate same-origin page values and reads each page only once across teardown entries', async () => {
  const one = page('main', permitted, 'one');
  const two = page('popup', permitted, 'two');
  const capture = makeCapture();
  const first = capture(failure, [one, two]);
  const later = capture(failure, []);
  expect(later).toBe(first);
  expect(await first).toEqual({ kind: 'sampled', pages: [
    { id: 'main', kind: 'read', origin: permitted, entries: [{ key: 'state', value: 'one' }] },
    { id: 'popup', kind: 'read', origin: permitted, entries: [{ key: 'state', value: 'two' }] },
  ] });
  expect(one.read).toHaveBeenCalledExactlyOnceWith(permitted, { maxEntries: 3, maxBytes: 64 }, expect.any(AbortSignal));
  expect(two.read).toHaveBeenCalledTimes(1);
});

it('never reads another scheme, port, or subdomain and fails closed if navigation wins the read', async () => {
  const wrongScheme = page('scheme', 'http://app.example.test:8443');
  const wrongPort = page('port', 'https://app.example.test');
  const wrongHost = page('host', 'https://cdn.app.example.test:8443');
  const race = page('race');
  race.read.mockResolvedValue({ kind: 'read', origin: 'https://other.example.test', entries: [{ key: 'state', value: 'other' }] });
  expect(await makeCapture()(failure, [wrongScheme, wrongPort, wrongHost, race])).toEqual({
    kind: 'sampled', pages: [
      { id: 'scheme', kind: 'outside_origin' },
      { id: 'port', kind: 'outside_origin' },
      { id: 'host', kind: 'outside_origin' },
      { id: 'race', kind: 'origin_changed' },
    ],
  });
  for (const p of [wrongScheme, wrongPort, wrongHost]) expect(p.read).not.toHaveBeenCalled();
});

it('keeps a retry independent of the previous attempt even when page identifiers are reused', async () => {
  const original = page('main', permitted, 'worker one');
  const retry = page('main', permitted, 'worker two');
  const before = makeCapture();
  const after = makeCapture();
  const earlierResult = await before(failure, [original]);
  expect(await after({ status: 'passed', expectedStatus: 'passed' }, [retry])).toEqual({ kind: 'skipped' });
  expect(await before(failure, [retry])).toBe(earlierResult);
  const retryResult = await makeCapture()(failure, [retry]);
  expect(retryResult).toMatchObject({ pages: [{ entries: [{ value: 'worker two' }] }] });
  expect(earlierResult).toMatchObject({ pages: [{ entries: [{ value: 'worker one' }] }] });
});

it('marks closed, over-budget and failed reads without leaking exception contents', async () => {
  const closed = page('closed');
  closed.isClosed.mockReturnValue(true);
  const oversized = page('large', permitted, 'é'.repeat(32));
  const broken = page('broken');
  broken.read.mockRejectedValue(new Error('synthetic-sensitive-detail'));
  expect(await makeCapture()(failure, [closed, oversized, broken])).toEqual({
    kind: 'sampled', pages: [{ id: 'closed', kind: 'closed' }, { id: 'large', kind: 'limit' }, { id: 'broken', kind: 'read_failed' }],
  });
  expect(closed.read).not.toHaveBeenCalled();
});

it('rejects ambiguous page ownership and bounds the number of pages before reading', async () => {
  const one = page('duplicate');
  const two = page('duplicate');
  expect(await makeCapture()(failure, [one, two])).toEqual({ kind: 'unavailable', reason: 'invalid_page_set' });
  expect(await makeCapture()(failure, [one, ...[1, 2, 3, 4].map((id) => page(String(id)))]))
    .toEqual({ kind: 'unavailable', reason: 'page_limit' });
  expect(one.read).not.toHaveBeenCalled();
});

it('returns completed pages on timeout and discards a late result after signalling cancellation', async () => {
  vi.useFakeTimers();
  const ready = page('ready');
  const late = page('late');
  let finishLate!: (result: Awaited<ReturnType<AttemptPage['read']>>) => void;
  late.read.mockReturnValue(new Promise((resolve) => { finishLate = resolve; }));
  const capture = makeCapture();
  const pending = capture(failure, [ready, late]);
  await vi.advanceTimersByTimeAsync(40);
  const result = await pending;
  expect(result).toMatchObject({ kind: 'sampled', pages: [{ id: 'ready', kind: 'read' }, { id: 'late', kind: 'timeout' }] });
  expect(late.read.mock.calls[0]?.[2].aborted).toBe(true);
  finishLate({ kind: 'read', origin: permitted, entries: [{ key: 'state', value: 'late-data' }] });
  expect(await capture(failure, [late])).toBe(result);
  expect(JSON.stringify(result)).not.toContain('late-data');
});

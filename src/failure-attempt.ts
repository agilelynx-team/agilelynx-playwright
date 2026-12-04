import type { TestInfo } from '@playwright/test';
import { webOrigin } from './storage.js';

interface Entry {
  key: string;
  value: string;
}

interface ReadLimits {
  maxEntries: number;
  maxBytes: number;
}

export type PageRead =
  | { kind: 'read'; origin: string; entries: Entry[]; local?: Entry[] }
  | { kind: 'origin_changed' | 'limit' | 'read_failed' };

export interface AttemptPage {
  id: string;
  url(): string;
  isClosed(): boolean;
  /** The adapter must check the top-level origin before reading and apply the limits before transfer. */
  read(origin: string, limits: ReadLimits, signal: AbortSignal): Promise<PageRead>;
}

type PageSample =
  | { id: string; kind: 'read'; origin: string; entries: Entry[]; local?: Entry[] }
  | { id: string; kind: 'closed' | 'outside_origin' | 'origin_changed' | 'limit' | 'read_failed' | 'timeout' };

type AttemptSample =
  | { kind: 'skipped' }
  | { kind: 'unavailable'; reason: 'timedOut' | 'interrupted' | 'no_pages' | 'page_limit' | 'invalid_page_set' }
  | { kind: 'sampled'; pages: PageSample[] };

interface HarnessOptions extends ReadLimits {
  origins: readonly string[];
  maxPages: number;
  timeoutMs: number;
}

function bounded(entries: Entry[], limits: ReadLimits): boolean {
  if (!Array.isArray(entries) || entries.length > limits.maxEntries) return false;
  let bytes = 0;
  for (const entry of entries) {
    if (typeof entry?.key !== 'string' || typeof entry.value !== 'string') return false;
    bytes += Buffer.byteLength(entry.key) + Buffer.byteLength(entry.value);
    if (bytes > limits.maxBytes) return false;
  }
  return true;
}

async function readOwnedPage(
  page: AttemptPage, origins: ReadonlySet<string>, limits: ReadLimits, signal: AbortSignal,
): Promise<PageSample> {
  try {
    if (page.isClosed()) return { id: page.id, kind: 'closed' };
    const origin = webOrigin(page.url());
    if (origin === undefined || !origins.has(origin)) return { id: page.id, kind: 'outside_origin' };
    const result = await page.read(origin, limits, signal);
    if (result.kind !== 'read') return { id: page.id, kind: result.kind };
    if (result.origin !== origin) return { id: page.id, kind: 'origin_changed' };
    if (!bounded(result.entries, limits)) return { id: page.id, kind: 'limit' };
    const copy = (entries: Entry[]) => entries.map(({ key, value }) => ({ key, value }));
    const local = result.local && bounded(result.local, limits) ? { local: copy(result.local) } : {};
    return { id: page.id, kind: 'read', origin, entries: copy(result.entries), ...local };
  } catch {
    return { id: page.id, kind: 'read_failed' };
  }
}

/** One instance per attempt. Callers provide page ownership and a bounded reader. */
export function createFailureAttemptCapture(options: HarnessOptions) {
  const origins = new Set(options.origins.filter((origin) => webOrigin(origin) === origin));
  const { maxPages, timeoutMs, maxEntries, maxBytes } = options;
  const limits = { maxEntries, maxBytes };
  let started: Promise<AttemptSample> | undefined;

  async function sample(pages: readonly AttemptPage[]): Promise<AttemptSample> {
    if (pages.length === 0) return { kind: 'unavailable', reason: 'no_pages' };
    if (pages.length > maxPages) return { kind: 'unavailable', reason: 'page_limit' };
    if (new Set(pages.map(({ id }) => id)).size !== pages.length) {
      return { kind: 'unavailable', reason: 'invalid_page_set' };
    }
    const controller = new AbortController();
    const collected = new Map<string, PageSample>();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<void>((resolve) => {
        deadline = setTimeout(() => {
          controller.abort();
          resolve();
        }, timeoutMs);
      });
      const reads = pages.map(async (page) => {
        const item = await readOwnedPage(page, origins, limits, controller.signal);
        if (!controller.signal.aborted) collected.set(item.id, item);
      });
      await Promise.race([Promise.all(reads), timeout]);
      return { kind: 'sampled', pages: pages.map(({ id }) => collected.get(id) ?? { id, kind: 'timeout' }) };
    } finally {
      clearTimeout(deadline);
    }
  }

  return ({ status, expectedStatus }: Pick<TestInfo, 'status' | 'expectedStatus'>, pages: readonly AttemptPage[]): Promise<AttemptSample> => {
    if (started) return started;
    if (origins.size === 0 || status === expectedStatus) return Promise.resolve({ kind: 'skipped' });
    if (status === 'timedOut' || status === 'interrupted') {
      return started = Promise.resolve({ kind: 'unavailable', reason: status });
    }
    if (status !== 'failed') return Promise.resolve({ kind: 'skipped' });
    // Freeze the list before either teardown can mutate it, and start it only after claiming ownership.
    const owned = [...pages];
    return started = Promise.resolve().then(() => sample(owned));
  };
}

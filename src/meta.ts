import type { Page } from '@playwright/test';

/** Per-test counters behind the `agilelynx-meta` attachment. */
export interface Counters {
  consoleErrors: number;
  failedRequests: number;
}

export function createCounters(): Counters {
  return { consoleErrors: 0, failedRequests: 0 };
}

export function resetCounters(c: Counters): void {
  c.consoleErrors = 0;
  c.failedRequests = 0;
}

/** Count `console.error` messages and failed requests of `page` into `counters` (a fresh set by default). */
export function trackPage(page: Page, counters: Counters = createCounters()): Counters {
  page.on('console', (m) => {
    if (m.type() === 'error') counters.consoleErrors += 1;
  });
  page.on('requestfailed', () => {
    counters.failedRequests += 1;
  });
  return counters;
}

export interface MetaBody extends Counters {
  project: string;
  profileName: string | undefined;
  kernelBuild: number | undefined;
  chromiumVersion: string | undefined;
  mode: 'agilelynx' | 'fallback';
  runId?: string;
  profileUsageId?: string | null;
  accountContextId?: string;
}

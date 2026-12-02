import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { test as packageTest, type Page, type TestInfo } from '../../../../src/index.js';
import { createFailureAttemptCapture, type AttemptPage } from '../../../../src/failure-attempt.js';
import { CAPTURE_REF_NAME, CAPTURE_REF_TYPE, failureCaptureForSession } from '../../../../src/failure-capture.js';

interface Attempt {
  remember(id: string, page: Page, failRead?: boolean): void;
  beforeClose(entry: 'page' | 'context'): Promise<void>;
}

function mark(info: TestInfo, fields: object): void {
  appendFileSync(process.env.M3_EVENT_FILE!, JSON.stringify({
    testId: info.testId, title: info.title, retry: info.retry, slot: info.parallelIndex, worker: info.workerIndex,
    hasGrant: Object.hasOwn(process.env, 'AGILELYNX_FAILURE_CAPTURE_GRANT'),
    ...fields,
  }) + '\n');
}

export const test = packageTest.extend<{ attempt: Attempt }>({
  attempt: async ({ agilelynxSession }, use, info) => {
    const origin = process.env.M3_ORIGIN!;
    const capture = createFailureAttemptCapture({ origins: [origin], maxPages: 4, maxEntries: 4, maxBytes: 256, timeoutMs: 1200 });
    const pages: AttemptPage[] = [];
    let first: Awaited<ReturnType<typeof capture>> | undefined;
    let staged = false;
    const reads: string[] = [];
    await use({
      remember(id, page, failRead = false) {
        pages.push({ id, url: () => page.url(), isClosed: () => page.isClosed(),
          read: async (allowed, limits, signal) => {
            reads.push(id);
            signal.throwIfAborted();
            if (failRead) throw Error(process.env.M3_ERROR_MARK!);
            // The main-world adapter is only for these synthetic browser pages.
            return page.evaluate(({ allowed, limits }) => {
              if (location.origin !== allowed) return { kind: 'origin_changed' as const };
              const store = sessionStorage;
              if (store.length > limits.maxEntries) return { kind: 'limit' as const };
              const entries: { key: string; value: string }[] = [];
              const encoder = new TextEncoder();
              let bytes = 0;
              for (let index = 0; index < store.length; index++) {
                const key = store.key(index);
                if (key === null) continue;
                const value = store.getItem(key);
                if (value === null) continue;
                bytes += encoder.encode(key).length + encoder.encode(value).length;
                if (bytes > limits.maxBytes) return { kind: 'limit' as const };
                entries.push({ key, value });
              }
              return { kind: 'read' as const, origin: location.origin, entries };
            }, { allowed, limits });
          },
        });
      },
      async beforeClose(entry) {
        const result = await capture(info, pages);
        if (first === undefined) first = result;
        mark(info, { entry, profile: agilelynxSession.profileId, status: info.status, kind: result.kind,
          sameSample: first === result, reads: [...reads],
          pages: result.kind === 'sampled' ? result.pages.map((page) => ({
            id: page.id, kind: page.kind,
            // Compare synthetic values without serializing the entries into any output.
            independent: page.kind === 'read'
              ? page.entries.length === 1 && page.entries[0]?.value === process.env.M3_STORAGE_MARK! + page.id
              : undefined,
          })) : [],
        });
        const wire = process.env.M3_WIRE ? failureCaptureForSession(agilelynxSession) : undefined;
        if (wire && !staged && result.kind === 'sampled' && info.status === 'failed') {
          staged = true;
          const ref = await wire.stage({ caseAttemptId: randomUUID(), testId: info.testId, project: info.project.name,
            retry: info.retry, parallelIndex: info.parallelIndex, workerIndex: info.workerIndex,
            status: info.status, expectedStatus: info.expectedStatus }, {
            origins: [], missing: [], pages: result.pages.flatMap((page) => page.kind !== 'read' ? [] : [{
              pageId: randomUUID(), origin: page.origin,
              sessionStorage: Object.fromEntries(page.entries.map(({ key, value }) => [key, value])),
            }]),
          }, performance.now() + 1_000);
          if (ref) await info.attach(CAPTURE_REF_NAME, { contentType: CAPTURE_REF_TYPE, body: JSON.stringify(ref) });
        }
      },
    });
  },
  context: async ({ context, attempt }, use) => {
    try { await use(context); }
    finally { await attempt.beforeClose('context'); }
  },
  page: async ({ page, attempt }, use) => {
    attempt.remember('main', page);
    try { await use(page); }
    finally { await attempt.beforeClose('page'); }
  },
});

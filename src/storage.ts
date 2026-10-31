import type { BrowserContext, Page } from '@playwright/test';
import type { StorageState } from './client.js';

const STORAGE_TYPES = 'local_storage,session_storage,indexeddb,cache_storage,service_workers';

/** http(s) origin of a URL, or undefined for about:, data:, chrome: and the like. */
export function webOrigin(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** Record the origin of every main-frame navigation of every page of `ctx` (popups included) into `origins`. */
export function trackOrigins(ctx: BrowserContext, origins: Set<string>): void {
  const track = (page: Page): void => {
    const add = (url: string): void => {
      const o = webOrigin(url);
      if (o) origins.add(o);
    };
    add(page.url());
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) add(frame.url());
    });
  };
  for (const p of ctx.pages()) track(p);
  ctx.on('page', track);
}

/**
 * `page.goto` that retries once on `net::ERR_ABORTED`: a freshly created page can still abort its
 * first navigation on some hosts (seen on Windows CI, ruling R15).
 */
export async function gotoRetryingAbort(page: Pick<Page, 'goto'>, url: string): Promise<void> {
  try {
    await page.goto(url);
  } catch (e) {
    if (!/net::ERR_ABORTED/.test(e instanceof Error ? e.message : String(e))) throw e;
    await page.goto(url);
  }
}

export interface LocalStorageItem {
  name: string;
  value: string;
}

const EMPTY_DOC = { status: 200, contentType: 'text/html', body: '<!doctype html>' } as const;

/**
 * Open a temporary page of `ctx` whose requests are all answered locally with an empty document
 * and service workers kept out (the site is never contacted and none of its scripts run), hand it
 * to `fn`, close it whatever happens. `prepare` is awaited on the page before the route goes in.
 */
async function withLocalPage<T>(
  ctx: BrowserContext,
  fn: (page: Page) => Promise<T>,
  prepare?: (page: Page) => Promise<void>,
): Promise<T> {
  const page = await ctx.newPage();
  try {
    await prepare?.(page);
    await page.waitForLoadState();
    // `route` never sees requests a registered service worker answers: tell the network layer of
    // this page to skip service workers, so no site script runs and nothing goes out.
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setBypassServiceWorker', { bypass: true }); // banned-words: allow CDP method name
    await page.route('**/*', (route) => route.fulfill(EMPTY_DOC));
    return await fn(page);
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Read the localStorage of each http(s) origin in `origins` through one temporary page (see
 * `withLocalPage`), whether or not a page of that origin is open. Origins with no entries are
 * left out; an origin that cannot be read is listed in `failed` instead of failing the rest.
 */
export async function readLocalStorage(
  ctx: BrowserContext,
  origins: Iterable<string>,
): Promise<{ origins: { origin: string; localStorage: LocalStorageItem[] }[]; failed: string[] }> {
  const out: { origin: string; localStorage: LocalStorageItem[] }[] = [];
  const failed: string[] = [];
  const list = [...new Set([...origins].map(webOrigin).filter((o): o is string => o !== undefined))];
  if (list.length === 0) return { origins: out, failed };
  await withLocalPage(ctx, async (page) => {
    for (const origin of list) {
      try {
        await gotoRetryingAbort(page, new URL('/', origin).href);
        const items = await page.evaluate(() =>
          Object.entries(localStorage).map(([name, value]) => ({ name, value: String(value) })),
        );
        if (items.length > 0) out.push({ origin, localStorage: items });
      } catch {
        failed.push(origin);
      }
    }
  });
  return { origins: out, failed };
}

/**
 * Put `ctx` back to the baseline: cookies replaced, storage of every touched and baseline origin
 * cleared, baseline localStorage written back. Approach A of docs/spikes/fresh-storage.md: a
 * temporary page whose requests are all answered locally with an empty document, so the site under
 * test is never contacted and none of its scripts run. Besides `touchedOrigins` and the baseline
 * origins, the origin of every page still open is cleared too (the initial page stays open all
 * worker long). `touchedOrigins` is emptied on success. `prepare` (the session's page-layer replay)
 * is awaited on the temporary page before its first navigation.
 */
export async function restoreBaseline(
  ctx: BrowserContext,
  state: StorageState,
  touchedOrigins: Set<string>,
  prepare?: (page: Page) => Promise<void>,
): Promise<void> {
  await withLocalPage(ctx, async (page) => {
    // Storage.clearDataForOrigin fails on a browser-level session; it needs a page target.
    const cdp = await ctx.newCDPSession(page);
    await ctx.clearCookies();
    const origins = new Set(touchedOrigins);
    for (const o of state.origins) origins.add(o.origin);
    for (const p of ctx.pages()) {
      const o = p === page ? undefined : webOrigin(p.url());
      if (o) origins.add(o);
    }
    for (const origin of origins) {
      await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: STORAGE_TYPES });
    }
    await cdp.detach().catch(() => {});
    await ctx.addCookies(state.cookies as Parameters<BrowserContext['addCookies']>[0]);
    for (const { origin, localStorage: items } of state.origins) {
      if (items.length === 0) continue;
      await gotoRetryingAbort(page, new URL('/', origin).href);
      await page.evaluate((list: LocalStorageItem[]) => {
        for (const { name, value } of list) localStorage.setItem(name, value);
      }, items as LocalStorageItem[]);
    }
  }, prepare);
  // Only after success: a failed restore keeps the origins for the next attempt. The temporary
  // page itself only visited baseline origins, which are always cleared.
  touchedOrigins.clear();
}

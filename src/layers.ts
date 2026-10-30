import type { BrowserContext, Page } from '@playwright/test';
import type { EnvSpec } from './env-spec.js';

/** Context-level run layer: applies once to the default context. */
export async function applyContextLayer(ctx: BrowserContext, spec: EnvSpec): Promise<void> {
  if (spec.offline !== undefined) await ctx.setOffline(spec.offline);
  if (spec.extraHttpHeaders) await ctx.setExtraHTTPHeaders(spec.extraHttpHeaders);
  if (spec.permissions) {
    await ctx.grantPermissions(spec.permissions, spec.baseUrl ? { origin: new URL(spec.baseUrl).origin } : undefined);
  }
}

async function replayOnce(page: Page, spec: EnvSpec): Promise<void> {
  if (spec.viewport) await page.setViewportSize(spec.viewport);
  if (spec.colorScheme || spec.reducedMotion) {
    await page.emulateMedia({
      ...(spec.colorScheme ? { colorScheme: spec.colorScheme } : {}),
      ...(spec.reducedMotion ? { reducedMotion: spec.reducedMotion } : {}),
    });
  }
  if (!spec.geolocation && !spec.locale && !spec.timezoneId) return;
  // The session is deliberately left attached: Chromium drops the geolocation override when the
  // session that set it detaches. It goes away with the page.
  const cdp = await page.context().newCDPSession(page);
  if (spec.geolocation) {
    await cdp.send('Emulation.setGeolocationOverride', { accuracy: 1, ...spec.geolocation });
  }
  if (spec.locale) await cdp.send('Emulation.setLocaleOverride', { locale: spec.locale });
  if (spec.timezoneId) await cdp.send('Emulation.setTimezoneOverride', { timezoneId: spec.timezoneId });
}

/**
 * Page-level run layer. Every page created after install is replayed exactly once; the returned
 * function awaits (and lazily starts) that same replay for a given page. Errors from a page that
 * was closed meanwhile are swallowed.
 */
export function installPageReplay(ctx: BrowserContext, spec: EnvSpec): (page: Page) => Promise<void> {
  const runs = new WeakMap<Page, Promise<void>>();
  const replay = (page: Page): Promise<void> => {
    let run = runs.get(page);
    if (!run) {
      run = replayOnce(page, spec).catch((e) => {
        // isClosed() can still be false while an in-flight call rejects with "Target closed".
        if (!page.isClosed() && !/closed/i.test(e instanceof Error ? e.message : String(e))) throw e;
      });
      runs.set(page, run);
    }
    return run;
  };
  ctx.on('page', (page) => {
    // Failures surface when the fixture awaits the same promise.
    replay(page).catch(() => {});
  });
  return replay;
}

/** Make relative `page.goto` URLs resolve against `baseUrl`, on this page instance only. */
export function wrapGotoWithBaseUrl(page: Page, baseUrl?: string): void {
  if (!baseUrl) return;
  const orig = page.goto.bind(page);
  page.goto = ((url: string, options?: Parameters<Page['goto']>[1]) =>
    orig(/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : new URL(url, baseUrl).toString(), options)) as Page['goto'];
}

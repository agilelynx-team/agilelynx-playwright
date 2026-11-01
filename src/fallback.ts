import { chromium, type BrowserContextOptions } from '@playwright/test';
import type { EnvSpec } from './env-spec.js';
import { createCounters, trackPage } from './meta.js';
import type { WorkerSession } from './session.js';

let warned = false;

/** Map the Env Spec run layers onto native `newContext` options; only keys the spec has. */
export function contextOptionsFor(spec: EnvSpec): BrowserContextOptions {
  const o: BrowserContextOptions = {};
  if (spec.viewport) o.viewport = spec.viewport;
  if (spec.colorScheme) o.colorScheme = spec.colorScheme;
  if (spec.reducedMotion) o.reducedMotion = spec.reducedMotion;
  if (spec.geolocation) o.geolocation = spec.geolocation;
  if (spec.permissions) o.permissions = spec.permissions;
  if (spec.offline !== undefined) o.offline = spec.offline;
  if (spec.extraHttpHeaders) o.extraHTTPHeaders = spec.extraHttpHeaders;
  if (spec.timezoneId) o.timezoneId = spec.timezoneId;
  if (spec.locale) o.locale = spec.locale;
  if (spec.baseUrl) o.baseURL = spec.baseUrl;
  return o;
}

/** Playwright's bundled Chromium with the Env Spec as native context options. No Profile is used. */
export async function openFallbackSession(
  spec: EnvSpec,
  specPath: string,
  headless: boolean,
): Promise<WorkerSession> {
  if (!warned) {
    warned = true;
    console.warn('[agilelynx] 未使用 Agilelynx：浏览器版本与档案未钉住');
  }
  const browser = await chromium.launch({ headless });
  try {
    const options = contextOptionsFor(spec);
    const counters = createCounters();
    const newContext = async () => {
      const c = await browser.newContext(options);
      c.on('page', (p) => trackPage(p, counters));
      return c;
    };
    // Not handed to tests: the `context` fixture creates a fresh one per test via newContext().
    const context = await newContext();
    return {
      mode: 'fallback',
      spec,
      specPath,
      context,
      browser,
      chromiumVersion: browser.version(),
      counters,
      replay: async () => {},
      newContext,
      close: async () => {
        await browser.close().catch(() => {});
      },
    };
  } catch (e) {
    await browser.close().catch(() => {});
    throw e;
  }
}

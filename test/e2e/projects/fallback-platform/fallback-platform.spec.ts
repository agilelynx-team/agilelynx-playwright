import { resolveAppDataDir, setPlatformForTesting } from '../../../../src/discovery.js';
import { test, expect, AgilelynxError } from '../../../../src/index.js';

// Linux CI without the app: a platform with no default app data directory, and no
// AGILELYNX_APP_DATA_DIR. Runs at load time, before any worker fixture.
setPlatformForTesting('linux');

test('unsupported platform falls back, headless by Playwright default', async ({ page, agilelynxSession }) => {
  let code: string | undefined;
  try {
    resolveAppDataDir();
  } catch (e) {
    code = e instanceof AgilelynxError ? e.code : String(e);
  }
  expect(code).toBe('unsupported_platform');
  expect(agilelynxSession.mode).toBe('fallback');
  // agilelynx.headless is unset in this project: Playwright's own `headless` (default true) applies.
  expect(await page.evaluate(() => navigator.userAgent)).toContain('HeadlessChrome');
  expect(page.viewportSize()).toEqual({ width: 640, height: 480 });
});

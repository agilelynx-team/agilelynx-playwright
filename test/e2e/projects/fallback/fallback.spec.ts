import { test, expect } from '../../../../src/index.js';

let firstContext: unknown;

test('fallback page gets the Env Spec run layers natively', async ({ page, context, agilelynxSession }) => {
  expect(agilelynxSession.mode).toBe('fallback');
  firstContext = context;
  expect(page.viewportSize()).toEqual({ width: 640, height: 480 });
  await page.setContent('<title>fb</title>');
  expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([640, 480]);
  expect(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
  expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('Asia/Tokyo');
  expect(await page.evaluate(() => navigator.language)).toBe('ja-JP');
});

test('each test gets a fresh context', async ({ context, page }) => {
  expect(context).not.toBe(firstContext);
  expect(page.context()).toBe(context);
});

test('browser fixture still throws browser_unavailable', async ({ browser }) => {
  expect(browser).toBeUndefined();
});

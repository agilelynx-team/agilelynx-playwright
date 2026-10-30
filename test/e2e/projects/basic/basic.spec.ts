import { test, expect } from '../../../../src/index.js';

const major = process.env['FIXTURE_KERNEL_MAJOR'];

test('page gets the page layer and the pinned kernel', async ({ page }) => {
  expect(page.viewportSize()).toEqual({ width: 640, height: 480 });
  await page.setContent('<title>ok</title>');
  expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([640, 480]);
  expect(await page.evaluate(() => navigator.userAgent)).toContain(`Chrome/${major}.`);
});

test('context is the persistent session context', async ({ context, page, agilelynxSession }) => {
  expect(context).toBe(agilelynxSession.context);
  expect(page.context()).toBe(context);
  expect(agilelynxSession.mode).toBe('agilelynx');
});

test('counts console errors and failed requests', async ({ page }) => {
  await page.setContent('<title>x</title>');
  await page.evaluate(() => console.error('boom'));
  await Promise.all([
    page.waitForEvent('requestfailed'),
    page.evaluate(() => fetch('http://127.0.0.1:9/').catch(() => undefined)),
  ]);
});

test('clean test', async ({ page }) => {
  await page.setContent('<title>clean</title>');
  await expect(page).toHaveTitle('clean');
});

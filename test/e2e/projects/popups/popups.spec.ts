import { test, expect } from '../../../../src/index.js';

// freshStorage is off here: pages a test opened are still closed, storage is left alone.
const OTHER = process.env['FIXTURE_OTHER']!;
const TIMEZONE = process.env['FIXTURE_TIMEZONE']!;

test('open a popup', async ({ context, page }) => {
  await page.goto(`${OTHER}/popup`);
  expect(await page.locator('html').getAttribute('data-first-timezone')).toBe(TIMEZONE);
  const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#open')]);
  await expect.poll(() => popup.evaluate(() => localStorage.getItem('popup'))).toBe('1');
  // The popup's first script can run before the context page event starts replay.
  await expect.poll(() => popup.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe(TIMEZONE);
});

test('popup closed, initial page kept, storage untouched', async ({ context, page }) => {
  expect(context.pages()).toHaveLength(2);
  expect(context.pages()).toContain(page);
  await page.goto(`${OTHER}/`);
  expect(await page.evaluate(() => localStorage.getItem('popup'))).toBe('1');
});

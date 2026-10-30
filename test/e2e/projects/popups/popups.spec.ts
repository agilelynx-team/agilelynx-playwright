import { test, expect } from '../../../../src/index.js';

// freshStorage is off here: pages a test opened are still closed, storage is left alone.
const OTHER = process.env['FIXTURE_OTHER']!;

test('open a popup', async ({ context, page }) => {
  await page.goto(`${OTHER}/popup`);
  const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#open')]);
  await expect.poll(() => popup.evaluate(() => localStorage.getItem('popup'))).toBe('1');
});

test('popup closed, initial page kept, storage untouched', async ({ context, page }) => {
  expect(context.pages()).toHaveLength(2);
  expect(context.pages()).toContain(page);
  await page.goto(`${OTHER}/`);
  expect(await page.evaluate(() => localStorage.getItem('popup'))).toBe('1');
});

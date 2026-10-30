import { test, expect } from '../../../../src/index.js';

test('failing test keeps a trace', async ({ page }) => {
  await page.setContent('<title>fail</title>');
  expect(1).toBe(2);
});

test('browser fixture is not available', async ({ browser }) => {
  expect(browser).toBeUndefined();
});

test('connection lost during a failing test', async ({ page, agilelynxSession }) => {
  await page.setContent('<title>lost</title>');
  await agilelynxSession.browser.close();
  expect('real failure').toBe('reported');
});

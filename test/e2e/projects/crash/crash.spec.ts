import { test, expect } from '../../../../src/index.js';

test('before crash', async ({ page }) => {
  await page.setContent('<title>a</title>');
  await expect(page).toHaveTitle('a');
});

test('crash the worker', async ({ page }) => {
  await page.setContent('<title>b</title>');
  process.exit(1);
});

test('after crash', async ({ page }) => {
  await page.setContent('<title>c</title>');
  await expect(page).toHaveTitle('c');
});

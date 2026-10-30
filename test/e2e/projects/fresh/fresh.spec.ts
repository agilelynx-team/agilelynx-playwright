import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from '../../../../src/index.js';

// Baseline (set by the parent): cookie `sid` for localhost, localStorage `token` on LOCAL.
const LOCAL = process.env['FIXTURE_LOCAL']!;
const OTHER = process.env['FIXTURE_OTHER']!;
const SID = process.env['FIXTURE_SID']!;

async function storageOf(page: Page, origin: string): Promise<Record<string, string>> {
  await page.goto(`${origin}/`);
  return page.evaluate(() => ({ ...localStorage }));
}

async function expectBaseline(context: BrowserContext, page: Page): Promise<void> {
  expect((await context.cookies()).map((c) => [c.name, c.value])).toEqual([['sid', SID]]);
  expect(await storageOf(page, LOCAL)).toEqual({ token: 'base-local' });
}

/** Change baseline storage, write another origin, and leave a popup open that writes its own state. */
async function dirty(context: BrowserContext, page: Page): Promise<void> {
  await page.goto(`${LOCAL}/`);
  await page.evaluate(() => {
    localStorage.setItem('token', 'changed');
    localStorage.setItem('extra', '1');
  });
  await context.clearCookies();
  await context.addCookies([{ name: 'dirty', value: '1', url: `${LOCAL}/` }]);
  await page.goto(`${OTHER}/popup`);
  await page.evaluate(() => localStorage.setItem('other', '1'));
  const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#open')]);
  await expect.poll(() => popup.evaluate(() => localStorage.getItem('popup'))).toBe('1');
}

test('baseline present at the first test', async ({ context, page }) => {
  await expectBaseline(context, page);
  await dirty(context, page);
});

test('other-origin localStorage and popup state cleared', async ({ context, page }) => {
  // Only the initial page and this test's page: the popup was closed after the previous test.
  expect(context.pages()).toHaveLength(2);
  expect(context.pages()).toContain(page);
  expect(await storageOf(page, OTHER)).toEqual({});
  expect((await context.cookies()).map((c) => c.name)).toEqual(['sid']);
  await dirty(context, page);
});

test('baseline present after a test that changed it', async ({ context, page }) => {
  await expectBaseline(context, page);
});

// The initial page stays open all worker long: its origin must be cleared on every restore, not
// only on the one right after it navigated there.
const initialPage = (context: BrowserContext, page: Page): Page => context.pages().find((p) => p !== page)!;

test('initial page navigates to another origin', async ({ context, page }) => {
  await initialPage(context, page).goto(`${OTHER}/`);
});

test('initial page writes storage without navigating', async ({ context, page }) => {
  const initial = initialPage(context, page);
  expect(initial.url()).toBe(`${OTHER}/`);
  await initial.evaluate(() => localStorage.setItem('initial', '1'));
});

test('storage written by the still-open initial page is cleared', async ({ context, page }) => {
  expect(initialPage(context, page).url()).toBe(`${OTHER}/`);
  expect(await storageOf(page, OTHER)).toEqual({});
});

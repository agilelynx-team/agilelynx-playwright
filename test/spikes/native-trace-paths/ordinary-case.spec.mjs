import { expect, test } from '@playwright/test';

async function openAndClick(page) {
  await page.goto(process.env.NATIVE_TRACE_SPIKE_ORIGIN);
  await page.getByRole('button', { name: 'Review order' }).click();
}

test('ordinary assertion failure', async ({ page, browser }, info) => {
  info.annotations.push({ type: 'chromium', description: browser.version() });
  await info.attach('synthetic-note', { body: 'synthetic trace attachment', contentType: 'text/plain' });
  async function exercise() {
    await openAndClick(page);
    await expect(page.getByRole('status')).toHaveText('Order approved', { timeout: 400 });
  }
  if (process.env.NATIVE_TRACE_SPIKE_PROFILE === 'boxed-step') {
    await test.step('synthetic named step', exercise, {
      box: true, location: { file: 'fixture-label.ts', line: 1, column: 1 },
    });
  } else {
    await exercise();
  }
});

test('ordinary runner timeout', async ({ page, browser }, info) => {
  info.annotations.push({ type: 'chromium', description: browser.version() });
  await openAndClick(page);
  test.setTimeout(3_500);
  await page.getByRole('button', { name: 'Absent fixture control' }).waitFor({ timeout: 0 });
});

test('ordinary passed comparison', async ({ page }) => {
  await openAndClick(page);
  await expect(page.getByRole('status')).toHaveText('Order reviewed');
});

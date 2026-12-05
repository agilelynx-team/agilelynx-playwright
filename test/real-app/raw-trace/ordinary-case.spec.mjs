const realApp = process.env.RAW_TRACE_REAL_APP === '1';
const { expect, test } = realApp ? await import('@agilelynx/playwright') : await import('@playwright/test');

async function prepareOrder(page) {
  await test.step('Open the order', async () => {
    const response = await page.goto(process.env.RAW_TRACE_SITE);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('status')).toHaveText('Waiting for details');
  });
  await test.step('Load order details and badge', async () => {
    await page.getByRole('button', { name: 'Load details' }).click();
    await expect(page.getByRole('status')).toHaveText('Order details: verified / Partner badge');
  });
  await test.step('Finalize the order', async () => {
    await page.getByRole('button', { name: 'Finalize' }).click();
    await expect(page.getByRole('status')).toHaveText('Order finalized');
  });
}

if (realApp) {
  const { witnessBrowser } = await import('./witness-d3.mjs');
  test.beforeEach(witnessBrowser);
} else {
  test.beforeEach(async ({ browser }, info) => {
    info.annotations.push({ type: 'chromium', description: browser.version() });
  });
}

test('ordinary assertion failure', async ({ page }) => {
  await prepareOrder(page);
  await expect(page.getByRole('status')).toHaveText('Order dispatched', { timeout: 400 });
});

test('ordinary runner timeout', async ({ page }) => {
  await prepareOrder(page);
  test.setTimeout(3_500);
  await page.getByRole('button', { name: 'Absent fulfillment control' }).waitFor({ timeout: 0 });
});

test('ordinary passed comparison', async ({ page }) => {
  await prepareOrder(page);
});

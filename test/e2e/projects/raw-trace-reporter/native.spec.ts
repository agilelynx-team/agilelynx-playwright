import { writeFile } from 'node:fs/promises';
import { test, expect } from '../../../../src/index.js';

if (process.env.RAW_TRACE_FIXTURE === 'file-trace') test.use({ trace: 'retain-on-failure' });

test('native failure stays failed', async ({ page }, info) => {
  await page.setContent('<title>Raw trace fixture</title><p>Synthetic trace sample</p>');
  await expect(page.getByText('Synthetic trace sample')).toBeVisible();
  if (process.env.RAW_TRACE_FIXTURE === 'custom' || process.env.RAW_TRACE_FIXTURE === 'ambiguous') {
    const path = info.outputPath('custom.zip');
    await writeFile(path, 'custom attachment bytes');
    await info.attach('trace', { path, contentType: 'application/zip' });
  }
  expect('original failure sentinel').toBe('passed');
});

if (process.env.RAW_TRACE_FIXTURE === 'retries') {
  test('native failure succeeds on retry', async ({ page }, info) => {
    await page.setContent('<title>Raw trace retry</title><p>Synthetic retry sample</p>');
    await expect(page.getByText('Synthetic retry sample')).toBeVisible();
    expect(info.retry).toBe(1);
  });
}

import type { Page } from '@playwright/test';
import { test } from './fixture.js';

async function seed(page: Page, id: string, other = false) {
  await page.goto((other ? process.env.M3_OTHER_ORIGIN : process.env.M3_ORIGIN)! + '/fixture');
  await page.evaluate((value) => sessionStorage.setItem('key', value), process.env.M3_STORAGE_MARK! + id);
}

test('page failure then clean retry', async ({ page, context, attempt }, info) => {
  await seed(page, 'main');
  const sibling = await context.newPage();
  attempt.remember('sibling', sibling);
  await seed(sibling, 'sibling');
  if (info.retry === 0) throw Error('original page failure');
});

test('context-only failure with inaccessible pages', async ({ context, attempt }) => {
  for (const id of ['context', 'foreign', 'closed', 'broken']) {
    const page = await context.newPage();
    attempt.remember(id, page, id === 'broken');
    await seed(page, id, id === 'foreign');
    if (id === 'closed') await page.close();
  }
  throw Error('original context failure');
});

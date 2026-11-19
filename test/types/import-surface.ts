// Type-checked by test/unit/exports.test.ts (tsc --noEmit -p test/types): a test file and a config
// written against @playwright/test compile with only the import source changed (package spec §1, §2.1).
import { test, expect, devices, defineConfig, AppClient, type Page, type Locator, type AgilelynxOptions, type ProfileAccessStatus, type ProfileAccessLimit, type ProfileAccessItem } from '../../src/index.js';

async function readAccess(client: AppClient) {
  const access: ProfileAccessStatus = await client.profileAccess();
  const limit: ProfileAccessLimit = access.limit;
  const items: ProfileAccessItem[] = access.profiles;
  if (limit.kind === 'limited') { const value: number = limit.value; void value; }
  void items;
}
void readAccess;

export default defineConfig<AgilelynxOptions>({
  use: { ...devices['Desktop Chrome'], agilelynx: { envSpec: './envs/m152-qa.env.json' } },
});

test('the package test is the extended one', async ({ page, agilelynxSession }) => {
  const p: Page = page;
  const l: Locator = p.locator('h1');
  await expect(l).toBeVisible();
  const mode: 'agilelynx' | 'fallback' = agilelynxSession.mode;
  void mode;
});

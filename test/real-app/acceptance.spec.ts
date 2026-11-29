import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from '@agilelynx/playwright';

const phase = process.env.AGILELYNX_J1_PHASE!;
const site = process.env.AGILELYNX_J1_ORIGIN!;
const chromiumVersion = process.env.AGILELYNX_J1_CHROMIUM!;
const kernelBuild = Number(process.env.AGILELYNX_J1_BUILD!);
const profiles = JSON.parse(process.env.AGILELYNX_J1_PROFILES!) as { id: string; name: string }[];
const stateDir = process.env.AGILELYNX_J1_STATE_DIR!;
const team = process.env.AGILELYNX_J1_MODE === 'team';

for (let track = 1; track <= 2; track++) {
  test.describe(`track ${track}`, () => {
    test.describe.configure({ mode: 'serial' });
    for (const iteration of phase === 'seed' ? [1] : [1, 2]) {
      test(`iteration ${iteration}`, async ({ page, agilelynxSession }, testInfo) => {
        const slot = testInfo.parallelIndex;
        const profile = profiles[slot]!;
        const role = `synthetic-${slot}`;
        expect(agilelynxSession.mode).toBe('agilelynx');
        expect(agilelynxSession.profileId).toBe(profile.id);
        expect(agilelynxSession.kernelBuild).toBe(kernelBuild);
        expect(agilelynxSession.browser.version()).toBe(chromiumVersion);
        await page.goto(site);

        if (phase === 'seed') {
          await page.evaluate((role) => {
            document.cookie = `j1_role=${role}; path=/; Max-Age=600`;
            localStorage.setItem('j1-role', role);
          }, role);
          const state = await agilelynxSession.context.storageState();
          const cookies = state.cookies.filter((item) => item.domain === '127.0.0.1' && item.name === 'j1_role' && item.value === role);
          const origins = state.origins.filter((item) => item.origin === site).map(({ origin, localStorage }) => ({
            origin, localStorage: localStorage.filter((item) => item.name === 'j1-role' && item.value === role),
          }));
          expect(cookies).toHaveLength(1);
          expect(origins).toHaveLength(1);
          expect(origins[0]!.localStorage).toHaveLength(1);
          await writeFile(join(stateDir, `slot-${slot}.json`), JSON.stringify({ cookies, origins }), { mode: 0o600, flag: 'wx' });
          return;
        }

        if (team) expect(agilelynxSession.profileUsageId).toMatch(/^[0-9a-f-]{36}$/);
        expect(await page.evaluate((role) =>
          document.cookie.split('; ').includes(`j1_role=${role}`) && localStorage.getItem('j1-role') === role, role)).toBe(true);
        if (phase === 'second' && iteration === 1) {
          await agilelynxSession.context.setOffline(true);
          try {
            expect(await page.evaluate(async () => {
              try { await fetch('/offline-probe', { cache: 'no-store' }); return false; }
              catch { return true; }
            })).toBe(true);
          } finally {
            await agilelynxSession.context.setOffline(false);
          }
          expect(await page.evaluate(async () => (await fetch('/online-probe', { cache: 'no-store' })).ok)).toBe(true);
        }
        await page.evaluate(() => {
          document.cookie = 'j1_role=changed; path=/';
          localStorage.setItem('j1-role', 'changed');
        });
        const file = testInfo.outputPath('acceptance.txt');
        await writeFile(file, `agilelynx-acceptance:${slot}\n`);
        await testInfo.attach('acceptance', { path: file, contentType: 'text/plain' });
        if (phase === 'failure' && slot === 0 && iteration === 2) throw new Error('deliberate acceptance exit-code sentinel');
      });
    }
  });
}

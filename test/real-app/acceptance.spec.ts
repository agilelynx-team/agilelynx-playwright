import { rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, expect } from '@agilelynx/playwright';
import { caseAttachment, sentinel, uuid } from './evidence.mjs';

const phase = process.env.AGILELYNX_J1_PHASE!;
const site = process.env.AGILELYNX_J1_ORIGIN!;
const chromiumVersion = process.env.AGILELYNX_J1_CHROMIUM!;
const kernelBuild = Number(process.env.AGILELYNX_J1_BUILD!);
const profiles = JSON.parse(process.env.AGILELYNX_J1_PROFILES!) as { id: string; name: string }[];
const stateDir = process.env.AGILELYNX_J1_STATE_DIR!;
const label = process.env.AGILELYNX_J1_CASE_RUN!;
const team = process.env.AGILELYNX_J1_MODE === 'team';

function extraStorage(slot: number, iteration: number) {
  const id = `${label}-s${slot}-i${iteration}`;
  return { cookie: `j1_extra_${id.replaceAll('-', '_')}`, local: `j1-extra-${id}` };
}

async function rendezvous(slot: number, pid: number) {
  const ready = join(stateDir, `${phase}-live-${slot}.json`);
  await writeFile(`${ready}.tmp`, JSON.stringify({ slot, pid }), { mode: 0o600, flag: 'wx' });
  await rename(`${ready}.tmp`, ready);
  const verified = join(stateDir, `${phase}-live-verified`);
  const deadline = performance.now() + 25_000;
  do {
    const exists = await stat(verified).then(() => true, (error) => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    });
    if (exists) return;
    await delay(40);
  } while (performance.now() < deadline);
  throw new Error('isolated host did not witness both browser processes');
}

for (let track = 1; track <= 2; track++) {
  test.describe(`track ${track}`, () => {
    test.describe.configure({ mode: 'serial' });
    for (const iteration of phase === 'seed' ? [1] : [1, 2]) {
      test(`${label} track ${track} iteration ${iteration}`, async ({ page, agilelynxSession }, testInfo) => {
        const slot = testInfo.parallelIndex;
        const profile = profiles[slot]!;
        const role = `synthetic-${slot}`;
        expect(agilelynxSession.mode).toBe('agilelynx');
        expect(agilelynxSession.profileId).toBe(profile.id);
        expect(agilelynxSession.kernelBuild).toBe(kernelBuild);
        expect(agilelynxSession.browser.version()).toBe(chromiumVersion);
        await page.goto(site);
        if (iteration === 1) {
          const cdp = await agilelynxSession.browser.newBrowserCDPSession();
          try {
            const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
            const browsers = processInfo.filter(({ type }) => type === 'browser');
            expect(browsers).toHaveLength(1);
            await rendezvous(slot, browsers[0]!.id);
          } finally {
            await cdp.detach();
          }
        }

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

        if (team) {
          expect(agilelynxSession.profileUsageId).toMatch(uuid);
          expect(agilelynxSession.runId).toMatch(uuid);
        }
        expect(await page.evaluate((role) =>
          document.cookie.split('; ').includes(`j1_role=${role}`) && localStorage.getItem('j1-role') === role, role)).toBe(true);
        const previous = extraStorage(slot, iteration - 1);
        expect(await page.evaluate(({ cookie, local }) => ({
          priorCookie: document.cookie.split('; ').some((item) => item.startsWith(`${cookie}=`)),
          priorLocal: localStorage.getItem(local) !== null,
          anyExtraCookie: document.cookie.split('; ').some((item) => item.startsWith('j1_extra_')),
          anyExtraLocal: Object.keys(localStorage).some((key) => key.startsWith('j1-extra-')),
        }), previous)).toEqual({ priorCookie: false, priorLocal: false, anyExtraCookie: false, anyExtraLocal: false });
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
        const extra = extraStorage(slot, iteration);
        expect(await page.evaluate(({ cookie, local }) => {
          document.cookie = 'j1_role=changed; path=/';
          localStorage.setItem('j1-role', 'changed');
          document.cookie = `${cookie}=present; path=/`;
          localStorage.setItem(local, 'present');
          return {
            extraCookieWritten: document.cookie.split('; ').includes(`${cookie}=present`),
            extraLocalWritten: localStorage.getItem(local) === 'present',
          };
        }, extra)).toEqual({ extraCookieWritten: true, extraLocalWritten: true });

        const attachment = `acceptance-${label}-s${slot}-i${iteration}`;
        const file = testInfo.outputPath('acceptance.txt');
        await writeFile(file, caseAttachment(attachment));
        await testInfo.attach(attachment, { path: file, contentType: 'text/plain' });
        const fails = phase === 'failure' && slot === 0 && iteration === 2;
        await writeFile(join(stateDir, `${phase}-case-${slot}-${iteration}.json`), JSON.stringify({
          label, track, iteration, slot, testId: testInfo.testId, workerIndex: testInfo.workerIndex,
          status: fails ? 'failed' : 'passed', attachment,
          profileId: agilelynxSession.profileId, profileName: agilelynxSession.profileName,
          ...(team ? { runId: agilelynxSession.runId, profileUsageId: agilelynxSession.profileUsageId } : {}),
        }), { mode: 0o600, flag: 'wx' });
        if (fails) throw new Error(sentinel);
      });
    }
  });
}

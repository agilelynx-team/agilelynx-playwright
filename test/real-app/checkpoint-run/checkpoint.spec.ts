import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { expect, test } from '@agilelynx/playwright';

test('opens the owned dev Profile after checkpoint readiness', async ({ agilelynxSession, page }, testInfo) => {
  expect(agilelynxSession.mode).toBe('agilelynx');
  if (agilelynxSession.mode !== 'agilelynx') throw new Error('Expected Agilelynx');
  expect(agilelynxSession.profileId).toBe(process.env.A5_PROFILE);
  expect(agilelynxSession.kernelBuild).toBe(Number(process.env.A5_BUILD));
  const version = agilelynxSession.browser.version();
  expect(version).toBe(process.env.A5_BROWSER_VERSION);
  expect(testInfo.parallelIndex).toBe(0);

  const cdp = await agilelynxSession.browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const browsers = processInfo.filter(({ type }) => type === 'browser');
  expect(browsers).toHaveLength(1);
  const pid = browsers[0].id;
  const witness = execFileSync(process.env.A5_WITNESS!, [process.env.A5_HOST_PID!, String(pid)], { encoding: 'utf8' });
  expect(witness === `${pid}\0${process.env.A5_KERNEL}\0`, 'CDP browser is the owned App child at the pinned kernel path').toBe(true);
  await cdp.detach();
  await page.goto(process.env.A5_SITE!);
  await expect(page).toHaveTitle('A5 real checkpoint browser');
  const marker = await page.evaluate((write) => {
    const key = 'a5-synthetic-marker';
    const value = 'a5-isolated-profile';
    const before = localStorage.getItem(key) === value;
    if (write) localStorage.setItem(key, value);
    return { before, after: localStorage.getItem(key) === value };
  }, process.env.A5_PHASE === 'named-passed');
  await writeFile(process.env.A5_BROWSER_EVIDENCE!, JSON.stringify({ pid, version, slot: testInfo.parallelIndex, marker }),
    { flag: 'wx', mode: 0o600 });

  expect(process.env.A5_PHASE, 'a5-deliberate-failure').not.toBe('named-failed');
});

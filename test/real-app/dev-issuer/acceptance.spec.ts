import { execFileSync } from 'node:child_process';
import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@agilelynx/playwright';

test('the installed consumer uses an owned browser and loads an independent loopback site', async ({
  page, agilelynxSession,
}) => {
  const scratch = process.env.ISSUER_SIGNALS!;
  const phase = process.env.ISSUER_PHASE!;
  expect(process.version).toBe('v20.19.0');
  expect(agilelynxSession.mode).toBe('agilelynx');
  expect(agilelynxSession.kernelBuild).toBe(0);
  expect(agilelynxSession.browser.version()).toBe('152.0.7977.140');
  const cdp = await agilelynxSession.browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const browsers = processInfo.filter((item) => item.type === 'browser');
  expect(browsers).toHaveLength(1);
  const pid = browsers[0].id;
  const executable = await realpath(process.env.ISSUER_KERNEL!);
  const seen = execFileSync(process.env.ISSUER_WITNESS!, [process.env.ISSUER_HOST_PID!, String(pid)], { encoding: 'utf8' });
  expect(seen).toBe(`${pid}\0${executable}\0`);
  await cdp.detach();

  await page.goto('/' + phase);
  await expect(page.getByRole('heading')).toHaveText('Independent TTL site');
  await writeFile(join(scratch, phase + '-browser'), String(pid), { flag: 'wx', mode: 0o600 });
  if (phase === 'online') {
    await expect.poll(async () => {
      try { await realpath(join(scratch, 'disconnect-applied')); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    }, { timeout: 15_000 }).toBe(true);
    // Reuse the same live page and browser after the issuer link has dropped.
    await page.goto('/online-held');
    await expect(page.getByRole('heading')).toHaveText('Independent TTL site');
  }
});

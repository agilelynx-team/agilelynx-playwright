import { execFileSync } from 'node:child_process';
import { realpath, writeFile } from 'node:fs/promises';
import { expect, test } from '@agilelynx/playwright';

const startPath = process.env.LOCALE_APP_ORIGIN! + '/api/v1/profiles/' + process.env.LOCALE_PROFILE_ID! + '/start';
const starts: { locale?: string; endpoint: string }[] = [];
const fetchApp = globalThis.fetch;
// Observe only this fixture's start body and response. Forward the request verbatim.
globalThis.fetch = async (input, init) => {
  const response = await fetchApp(input, init);
  if (input === startPath && init?.method === 'POST' && response.ok && typeof init.body === 'string') {
    const start = JSON.parse(init.body);
    const { cdpEndpoint } = await response.clone().json();
    starts.push({ ...(start.runtime.locale === undefined ? {} : { locale: start.runtime.locale }), endpoint: cdpEndpoint });
  }
  return response;
};

test('observes the real Profile language on the first document', async ({ page, agilelynxSession }) => {
  const expected = JSON.parse(process.env.LOCALE_EXPECTED!) as { languages: string[]; locale?: string };
  expect(agilelynxSession.mode).toBe('agilelynx');
  expect(agilelynxSession.profileId).toBe(process.env.LOCALE_PROFILE_ID);
  expect(agilelynxSession.kernelBuild).toBe(0);
  expect(agilelynxSession.browser.version()).toBe('152.0.7977.140');
  expect(starts).toHaveLength(1);
  expect(Object.hasOwn(starts[0], 'locale')).toBe(Object.hasOwn(expected, 'locale'));
  expect(starts[0].locale).toBe(expected.locale);

  const cdp = await agilelynxSession.browser.newBrowserCDPSession();
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const browsers = processInfo.filter((item) => item.type === 'browser');
  expect(browsers).toHaveLength(1);
  const pid = browsers[0].id;
  const heard = execFileSync(process.env.LOCALE_WITNESS!, [process.env.LOCALE_HOST_PID!, String(pid)], { encoding: 'utf8' });
  expect(heard).toBe(`${pid}\0${await realpath(process.env.LOCALE_KERNEL!)}\0`);
  await cdp.detach();

  await page.goto(process.env.LOCALE_PAGE_URL!);
  await expect(page).toHaveTitle('Locale response');
  const observed = await page.evaluate(() => ({ language: navigator.language, languages: [...navigator.languages] }));
  expect(observed).toEqual({ language: expected.languages[0], languages: expected.languages });
  await writeFile(process.env.LOCALE_SAMPLE!, JSON.stringify({ ...observed, endpoint: starts[0].endpoint, pid }),
    { flag: 'wx', mode: 0o600 });
});

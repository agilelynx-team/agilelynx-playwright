import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';

export async function witnessBrowser({ agilelynxSession: session }, info) {
  assert.equal(session.mode, 'agilelynx');
  assert.equal(session.kernelBuild, 0);
  const version = session.browser.version();
  assert.equal(version, '152.0.7977.140');
  const cdp = await session.browser.newBrowserCDPSession();
  try {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    const [browser, ...others] = processInfo.filter(({ type }) => type === 'browser');
    assert(browser && others.length === 0);
    const executable = await realpath(process.env.D3_KERNEL);
    const output = execFileSync(process.env.D3_WITNESS, [process.env.D3_APP_PID, String(browser.id)], { encoding: 'utf8' });
    assert.equal(output, `${browser.id}\0${executable}\0`, 'CDP did not belong to the supplied branded kernel under this app');
    info.annotations.push({ type: 'chromium', description: version });
    appendFileSync(process.env.D3_WIRE, JSON.stringify({ event: 'browser', testId: info.testId,
      workerIndex: info.workerIndex, pid: browser.id, version, build: session.kernelBuild }) + '\n', { mode: 0o600 });
  } finally {
    await cdp.detach();
  }
}

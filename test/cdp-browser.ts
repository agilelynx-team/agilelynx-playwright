import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

export interface CdpBrowser {
  /** `ws://…` browser endpoint, as the app would hand out in `cdpEndpoint`. */
  endpoint: string;
  close(): Promise<void>;
}

/** Start Playwright's bundled Chromium with a CDP port chosen by the OS and wait until it reports the endpoint. */
export async function startCdpBrowser(timeoutMs = 30_000): Promise<CdpBrowser> {
  const dir = await mkdtemp(join(tmpdir(), 'agilelynx-cdp-'));
  const args = [
    '--remote-debugging-port=0',
    `--user-data-dir=${dir}`,
    '--headless=new',
    '--no-first-run',
    '--no-default-browser-check',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    'about:blank',
  ];
  const child = spawn(chromium.executablePath(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const cleanup = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((r) => child.once('exit', () => r()));
      child.kill();
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  };

  try {
    const endpoint = await new Promise<string>((resolve, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error('timed out waiting for DevTools endpoint')), timeoutMs);
      child.stderr!.on('data', (d: Buffer) => {
        buf += d.toString();
        const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.once('error', (e) => { clearTimeout(timer); reject(e); });
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`browser exited early (${code})`)); });
    });
    child.stderr!.resume();
    return { endpoint, close: cleanup };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

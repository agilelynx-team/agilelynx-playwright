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

/**
 * Playwright's own default Chromium switches, copied from playwright-core 1.64.1
 * (`chromiumSwitches()` in lib/coreBundle.js, source: server/chromium/chromiumSwitches.ts).
 * Not exported by Playwright, so they are mirrored here. Re-sync on a Playwright upgrade.
 *
 * The one that matters most: `--disable-field-trial-config`. Without it, Chrome for Testing applies
 * its built-in fieldtrial_testing_config and turns on hundreds of experiments that real Chrome
 * users and Playwright-launched browsers never run together (startup task inhibition, cookie store
 * early init, non-blocking network context creation, navigation and process-reuse experiments,
 * Glic, ...). `--disable-background-networking`, `--disable-component-update` and the
 * `--disable-features` list (which includes the Windows-only `AutoDeElevate`) remove further
 * startup work that Playwright's launcher never has.
 */
const DISABLED_FEATURES = [
  'AvoidUnnecessaryBeforeUnloadCheckSync',
  'DestroyProfileOnBrowserClose',
  'DialMediaRouteProvider',
  'GlobalMediaControls',
  'HttpsUpgrades',
  'LensOverlay',
  'MediaRouter',
  'PaintHolding',
  'ThirdPartyStoragePartitioning',
  'BlockOriginHeaderModificationOnRedirect',
  'AvoidCorsURLLoaderRestartOnRedirect',
  'Translate',
  'AutoDeElevate',
  'OptimizationHints',
  'NetworkTimeServiceQuerying',
  'AimEnabled',
  'msForceBrowserSignIn',
  'msEdgeUpdateLaunchServicesPreferredVersion',
];
const PLAYWRIGHT_SWITCHES = [
  '--disable-field-trial-config',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-back-forward-cache',
  '--disable-breakpad',
  '--disable-client-side-phishing-detection',
  '--disable-component-extensions-with-background-pages',
  '--disable-component-update',
  '--no-default-browser-check',
  '--disable-default-apps',
  '--disable-dev-shm-usage',
  '--disable-edgeupdater',
  '--disable-extensions',
  `--disable-features=${DISABLED_FEATURES.join(',')}`,
  '--enable-features=CDPScreenshotNewSurface',
  '--allow-pre-commit-input',
  '--disable-hang-monitor',
  '--disable-ipc-flooding-protection',
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--disable-renderer-backgrounding',
  '--disable-updater-scheduler',
  '--force-color-profile=srgb',
  '--metrics-recording-only',
  '--no-first-run',
  '--password-store=basic',
  '--use-mock-keychain',
  '--no-service-autorun',
  '--export-tagged-pdf',
  '--disable-search-engine-choice-screen',
  '--unsafely-disable-devtools-self-xss-warnings',
  '--edge-skip-compat-layer-relaunch',
  '--disable-infobars',
  '--disable-sync',
];

const STDERR_TAIL = 4096;

/**
 * Start Playwright's bundled Chromium with a CDP port chosen by the OS, the way the app hands one
 * out: one default context whose initial page is about:blank. Returns only once the browser is
 * settled, mirroring what Playwright's own persistent launch waits for
 * (`BrowserContext.loadDefaultContextAsIs`): the initial page exists, is initialised and has
 * fired `load`. A cookie read then proves the default context's cookie store answers. Each step is
 * bounded by `timeoutMs` and fails with the browser's stderr tail instead of hanging a test.
 */
export async function startCdpBrowser(timeoutMs = 30_000): Promise<CdpBrowser> {
  const deadline = Date.now() + timeoutMs;
  const dir = await mkdtemp(join(tmpdir(), 'agilelynx-cdp-'));
  const args = [
    ...PLAYWRIGHT_SWITCHES,
    '--remote-debugging-port=0',
    `--user-data-dir=${dir}`,
    '--headless=new',
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
    'about:blank',
  ];
  const child = spawn(chromium.executablePath(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-STDERR_TAIL);
  });
  const fail = (msg: string, cause?: unknown) =>
    new Error(`${msg}${cause ? `: ${cause instanceof Error ? cause.message : String(cause)}` : ''}\n--- browser stderr (tail) ---\n${stderr}`);
  const cleanup = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((r) => child.once('exit', () => r()));
      child.kill();
      await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  };
  const exited = new Promise<never>((_, reject) => {
    child.once('error', (e) => reject(fail('browser failed to start', e)));
    child.once('exit', (code) => reject(fail(`browser exited early (${code})`)));
  });
  exited.catch(() => {});
  /** Race `p` against the overall deadline and an early browser exit. */
  const bounded = <T>(what: string, p: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(fail(`timed out waiting for ${what}`)), Math.max(0, deadline - Date.now()));
    });
    return Promise.race([p, timeout, exited]).finally(() => clearTimeout(timer));
  };

  try {
    const endpoint = await bounded(
      'the DevTools endpoint',
      new Promise<string>((resolve) => {
        const onData = () => {
          const m = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
          if (m) {
            child.stderr!.off('data', onData);
            resolve(m[1]!);
          }
        };
        child.stderr!.on('data', onData);
      }),
    );
    await bounded('the initial page to settle', waitUntilSettled(endpoint));
    return { endpoint, close: cleanup };
  } catch (e) {
    await cleanup();
    throw e instanceof Error && e.message.includes('--- browser stderr') ? e : fail('browser not ready', e);
  }
}

/**
 * "DevTools listening" is printed as soon as the DevTools server is up, which can be before the
 * startup tab exists or has committed about:blank. Wait the way Playwright's persistent launch
 * does, then disconnect (connectOverCDP's close() only drops the connection).
 */
async function waitUntilSettled(endpoint: string): Promise<void> {
  const browser = await chromium.connectOverCDP(endpoint);
  try {
    const contexts = browser.contexts();
    if (contexts.length !== 1) throw new Error(`expected 1 default context, got ${contexts.length}`);
    const ctx = contexts[0]!;
    const page = ctx.pages()[0] ?? (await ctx.waitForEvent('page', { timeout: 0 }));
    await page.waitForLoadState('load', { timeout: 0 });
    if (page.url() !== 'about:blank') throw new Error(`initial page is on ${page.url()}, expected about:blank`);
    await ctx.cookies();
  } finally {
    await browser.close().catch(() => {});
  }
}

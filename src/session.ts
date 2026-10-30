import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { AppClient, type StartBody, type StartResult, type StorageState } from './client.js';
import { resolveAppDataDir } from './discovery.js';
import { loadEnvSpec, type EnvSpec } from './env-spec.js';
import { AgilelynxError, hintFor } from './errors.js';
import { applyContextLayer, installPageReplay } from './layers.js';
import { openFallbackSession } from './fallback.js';
import { createCounters, trackPage, type Counters } from './meta.js';
import { restoreBaseline, trackOrigins } from './storage.js';

export interface AgilelynxOptions {
  agilelynx: {
    /** Env Spec path, relative to the config directory. `AGILELYNX_ENV` overrides it. */
    envSpec: string;
    fallback?: 'error' | 'playwright';
    freshStorage?: boolean;
    headless?: boolean;
    trace?: 'retain-on-failure' | 'on' | 'off';
    appDataDir?: string;
  };
}
export type AgilelynxConfig = AgilelynxOptions['agilelynx'];

export interface WorkerSession {
  mode: 'agilelynx' | 'fallback';
  spec: EnvSpec;
  specPath: string;
  profileName?: string;
  profileId?: string;
  context: BrowserContext;
  browser: Browser;
  kernelBuild?: number;
  chromiumVersion?: string;
  /** Console-error / failed-request counters for every page of the context; reset per test. */
  counters: Counters;
  /** Await the page-level run layer for `page` (runs at most once per page). */
  replay(page: Page): Promise<void>;
  /** Fallback only: a fresh context with the Env Spec as native options. */
  newContext?(): Promise<BrowserContext>;
  /** agilelynx + `freshStorage` only: put the context back to the Profile's baseline (in memory). */
  restoreStorage?(): Promise<void>;
  /** agilelynx only: close every page opened since the session started; the initial page stays. */
  closeTestPages?(): Promise<void>;
  /** Disconnect, then stop the Profile. Never throws. */
  close(): Promise<void>;
}

export function warn(msg: string): void {
  console.warn(`[agilelynx] ${msg}`);
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Display form of a command-line argument: plain paths (POSIX, Windows, 8.3 short names with `~`)
 * as is; anything else in double quotes. Backslashes are never escaped: they are literal inside
 * double quotes in cmd, PowerShell and (for the characters a path holds) POSIX shells.
 */
const shellArg = (s: string): string => (/^[\w./\\:@%+=,~-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`);

/** The CLI command that saves a baseline for `profileName`; `specPath` is absolute, so any cwd works. */
export function saveCommand(specPath: string, profileName: string): string {
  return `npx agilelynx baseline save --env ${shellArg(specPath)} --profile ${shellArg(profileName)}`;
}

/**
 * The Profile's baseline, fetched once per worker; never written to disk or logged. The save hint
 * names the absolute Env Spec path: the CLI resolves --env against its own working directory.
 */
async function fetchBaseline(client: AppClient, id: string, specPath: string, profileName: string): Promise<StorageState> {
  try {
    return (await client.getBaseline(id)).storageState;
  } catch (e) {
    if (e instanceof AgilelynxError && e.code === 'baseline_missing') {
      e.hint = `freshStorage 需要基线：运行 ${saveCommand(specPath, profileName)}`;
    }
    throw e;
  }
}

/** `start` request body: process-level runtime from the Env Spec. */
export function startBodyFor(spec: EnvSpec, headless: boolean): StartBody {
  const runtime: { timezoneId?: string; locale?: string } = {};
  if (spec.timezoneId) runtime.timezoneId = spec.timezoneId;
  if (spec.locale) runtime.locale = spec.locale;
  return { headless, runtime };
}

/**
 * connectOverCDP, take the single default context and check the kernel major from the UA.
 * Closes the connection itself when a check fails.
 */
export async function connectDefaultContext(
  endpoint: string,
  kernelMajor: number,
): Promise<{ browser: Browser; context: BrowserContext }> {
  const browser = await chromium.connectOverCDP(endpoint);
  try {
    const contexts = browser.contexts();
    if (contexts.length !== 1) {
      throw new AgilelynxError('internal', `CDP 默认上下文数为 ${contexts.length}`, hintFor('internal'));
    }
    const cdp = await browser.newBrowserCDPSession();
    const { userAgent } = (await cdp.send('Browser.getVersion')) as { userAgent: string };
    await cdp.detach().catch(() => {});
    if (!userAgent.includes(`Chrome/${kernelMajor}.`)) {
      throw new AgilelynxError(
        'kernel_mismatch',
        `浏览器内核报告的 UA 不含 Chrome/${kernelMajor}.（实际：${userAgent}），拒绝在错误的大版本上运行`,
        '检查 Profile 使用的浏览器内核大版本',
      );
    }
    return { browser, context: contexts[0]! };
  } catch (e) {
    await browser.close().catch(() => {});
    throw e;
  }
}

export async function startProfile(client: AppClient, id: string, body: StartBody, spec: EnvSpec): Promise<StartResult> {
  try {
    return await client.start(id, body);
  } catch (e) {
    if (e instanceof AgilelynxError && e.code === 'kernel_missing') {
      e.hint = hintFor('kernel_missing', undefined, { kernelMajor: spec.kernelMajor });
    }
    throw e;
  }
}

/** Per-worker session, package spec §3.1–§3.2. */
export async function openWorkerSession(
  opts: AgilelynxConfig,
  parallelIndex: number,
  configDir: string,
): Promise<WorkerSession> {
  try {
    return await openAgilelynxSession(opts, parallelIndex, configDir);
  } catch (e) {
    // Only "no usable app / kernel" falls back; ticket and profile errors are real problems.
    const eligible = e instanceof AgilelynxError && (e.code === 'app_not_running' || e.code === 'kernel_missing');
    if (opts.fallback !== 'playwright' || !eligible) throw e;
    const { spec, absPath } = await loadEnvSpec(envSpecArg(opts), configDir);
    return openFallbackSession(spec, absPath, opts.headless ?? false);
  }
}

function envSpecArg(opts: AgilelynxConfig): string {
  const specArg = process.env['AGILELYNX_ENV'] || opts.envSpec;
  if (!specArg) {
    throw new AgilelynxError('env_spec_invalid', '未配置 Env Spec：设置 use.agilelynx.envSpec 或环境变量 AGILELYNX_ENV', hintFor('env_spec_invalid'));
  }
  return specArg;
}

async function openAgilelynxSession(
  opts: AgilelynxConfig,
  parallelIndex: number,
  configDir: string,
): Promise<WorkerSession> {
  const client = await AppClient.connect(resolveAppDataDir(opts.appDataDir));

  const { spec, absPath } = await loadEnvSpec(envSpecArg(opts), configDir);

  const profileName = spec.profiles[parallelIndex];
  if (profileName === undefined) {
    throw new AgilelynxError(
      'env_spec_invalid',
      `workers 数超过 Env Spec 的 profiles 数（需要至少 ${parallelIndex + 1} 个）`,
      hintFor('env_spec_invalid'),
    );
  }
  const profile = (await client.profiles()).find((p) => p.name === profileName);
  if (!profile) {
    throw new AgilelynxError('profile_not_found', `应用里没有名为「${profileName}」的 Profile`, hintFor('profile_not_found'));
  }
  if (profile.kernelMajor !== spec.kernelMajor) {
    throw new AgilelynxError(
      'profile_kernel_mismatch',
      `Profile「${profileName}」的浏览器内核是 M${profile.kernelMajor}，Env Spec 要求 M${spec.kernelMajor}`,
      hintFor('profile_kernel_mismatch'),
    );
  }

  const body = startBodyFor(spec, opts.headless ?? false);

  let started = await startProfile(client, profile.id, body, spec);

  const stop = async (): Promise<void> => {
    try {
      await client.stop(profile.id);
    } catch (e) {
      warn(`停止 Profile「${profileName}」失败：${errMsg(e)}`);
    }
  };

  let browser: Browser | undefined;
  const close = async (): Promise<void> => {
    try {
      await browser?.close();
    } catch (e) {
      warn(`断开 CDP 连接失败：${errMsg(e)}`);
    }
    await stop();
  };

  // From here on the profile may be running: every failure goes through close().
  try {
    if (!started.cdpReady) {
      await client.stop(profile.id);
      started = await startProfile(client, profile.id, body, spec);
    }
    if (!started.cdpReady || !started.cdpEndpoint) {
      throw new AgilelynxError('internal', `Profile「${profileName}」启动后 CDP 仍未就绪（已重试一次）`, hintFor('internal'));
    }
    for (const w of started.warnings ?? []) warn(w);

    const baseline = opts.freshStorage ? await fetchBaseline(client, profile.id, absPath, profileName) : undefined;

    const attached = await connectDefaultContext(started.cdpEndpoint, spec.kernelMajor);
    browser = attached.browser;
    const context = attached.context;
    const initialPages = new Set(context.pages());
    const touchedOrigins = new Set<string>();
    trackOrigins(context, touchedOrigins);

    await applyContextLayer(context, spec);
    const replay = installPageReplay(context, spec);
    const counters = createCounters();
    for (const p of context.pages()) trackPage(p, counters);
    context.on('page', (p) => trackPage(p, counters));

    return {
      mode: 'agilelynx',
      spec,
      specPath: absPath,
      profileName,
      profileId: profile.id,
      context,
      browser,
      kernelBuild: started.kernelBuild,
      chromiumVersion: started.chromiumVersion,
      counters,
      replay,
      ...(baseline ? { restoreStorage: () => restoreBaseline(context, baseline, touchedOrigins, replay) } : {}),
      closeTestPages: async () => {
        for (const p of context.pages()) {
          if (!initialPages.has(p)) await p.close().catch(() => {});
        }
      },
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}

import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { AppClient, REQUEST_TIMEOUT_MS, START_TIMEOUT_MS, type StartBody, type StartResult, type StorageState } from './client.js';
import { resolveAppDataDir } from './discovery.js';
import { loadEnvSpec, type ScenarioSpec } from './env-spec.js';
import { AgilelynxError, hintFor } from './errors.js';
import { applyContextLayer, installPageReplay } from './layers.js';
import { openFallbackSession } from './fallback.js';
import { createCounters, trackPage, type Counters } from './meta.js';
import { restoreBaseline, trackOrigins } from './storage.js';
import { envSpecDigest, rawTraceBinding, reporterRunBinding } from './run-binding.js';
import { CAPTURE_ASSOCIATION_MS, CaptureLaunchNotSent, bindCaptureWorker, captureForClient, captureUsage,
  type CaptureLaunch, type CaptureLaunchEvidence, type FailureCaptureClient } from './failure-capture.js';
import { CHECKPOINT_ENV, CHECKPOINT_WAIT_MS, checkpointError, checkpointForClient, readCheckpointChoice,
  type CheckpointChoice, type CheckpointTransport } from './checkpoint-run.js';
import type { RunBinding, ScopedClient, ScopedProfile } from './scoped-client.js';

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
  spec: ScenarioSpec;
  specPath: string;
  profileName?: string;
  profileId?: string;
  profileUsageId?: string | null;
  runId?: string;
  accountContextId?: string;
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

const WORKER_START_AND_CLEANUP_MS = 240_000;
const rawTraceBindings = new WeakMap<WorkerSession, NonNullable<ReturnType<typeof rawTraceBinding>>>();
export const rawTraceForSession = (session: WorkerSession) => rawTraceBindings.get(session);

/** The worker fixture also needs time for one optional freshStorage baseline GET after start. */
export const WORKER_SETUP_TIMEOUT_MS = WORKER_START_AND_CLEANUP_MS + REQUEST_TIMEOUT_MS;

/**
 * Codes that mean "no usable app or kernel here", the only ones `fallback: 'playwright'` covers
 * (package spec §3.4). An app that answers slowly (`app_timeout`), ticket and Profile errors are
 * real problems the user has to see.
 */
const FALLBACK_CODES: ReadonlySet<string> = new Set(['app_not_running', 'kernel_missing', 'unsupported_platform']);

export function fallbackEligible(e: unknown): boolean {
  return e instanceof AgilelynxError && FALLBACK_CODES.has(e.code);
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
async function fetchBaseline(load: () => Promise<{ storageState: StorageState }>, specPath: string, profileName: string): Promise<StorageState> {
  try {
    return (await load()).storageState;
  } catch (e) {
    if (e instanceof AgilelynxError && e.code === 'baseline_missing') {
      e.hint = `freshStorage 需要基线：运行 ${saveCommand(specPath, profileName)}`;
    }
    throw e;
  }
}

/** App `start` request body with locale and the platform-specific timezone request. */
export function startBodyFor(spec: ScenarioSpec, headless: boolean): StartBody {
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

const isKeychainTimeout = (e: unknown): boolean => e instanceof AgilelynxError && e.code === 'keychain_timeout';

/** Reserve for connectOverCDP and context setup after the last start. */
export const CONNECT_RESERVE_MS = 20_000;

/**
 * Latest completion time allowed for an extra `start`. The baseline allowance does not extend
 * the start retry window. Reserve one ordinary request for cleanup and time for CDP setup.
 */
export function setupDeadline(now: number = Date.now()): number {
  return now + WORKER_START_AND_CLEANUP_MS - REQUEST_TIMEOUT_MS - CONNECT_RESERVE_MS;
}

export interface StartReadyOptions {
  /** Warning sink; workers use `warn`, the CLI writes to its own stderr. */
  warn?: (msg: string) => void;
  /** Defaults to `setupDeadline()` taken when the call begins. */
  deadline?: number;
  start?: () => Promise<StartResult>;
}

const fitsBefore = (deadline: number, extraMs = 0): boolean => Date.now() + extraMs + START_TIMEOUT_MS <= deadline;

function kernelHint(e: unknown, spec: ScenarioSpec): void {
  if (e instanceof AgilelynxError && e.code === 'kernel_missing') {
    e.hint = hintFor('kernel_missing', undefined, { kernelMajor: spec.kernelMajor });
  }
}

/**
 * Start a Profile until its CDP endpoint is ready (package spec §3.2 step 2). Only the first
 * `start` may be retried, and only once, on `keychain_timeout` (the app waited over 60 s for a
 * keychain authorization), with a warning; a second one is thrown. On `cdpReady:false` stop it and
 * start once more with a single plain start (no keychain retry). An initial error does not prove
 * there is no instance: kernel_timeout can mean the app kept a live process and claim after an
 * existing endpoint failed its readiness recheck; transport failure is also not proof of cleanup.
 * The app owns new-spawn versus existing-instance cleanup. Only keychain_timeout gets the existing
 * best-effort stop here, since the app may still be waiting. Once start has succeeded, any later
 * failure calls stop (which must not throw) before rethrowing; the caller owns cleanup only after
 * this returns. No retry or extra start
 * begins unless it can end before `deadline`. Used by worker sessions and by `agilelynx baseline save`.
 */
export async function startProfileReady(
  client: AppClient,
  profile: { id: string; name: string },
  body: StartBody,
  spec: ScenarioSpec,
  stop: () => Promise<void>,
  opts: StartReadyOptions = {},
): Promise<StartResult & { cdpEndpoint: string }> {
  const say = opts.warn ?? warn;
  const deadline = opts.deadline ?? setupDeadline();
  const start = opts.start ?? (() => client.start(profile.id, body));
  let started: StartResult;
  try {
    try {
      started = await start();
    } catch (e) {
      if (!isKeychainTimeout(e) || !fitsBefore(deadline)) throw e;
      say(hintFor('keychain_timeout'));
      started = await start();
    }
  } catch (e) {
    kernelHint(e, spec);
    // The app may still be waiting on the keychain for this Profile; a stop is queued behind it.
    if (isKeychainTimeout(e)) await stop();
    throw e;
  }
  try {
    if (!started.cdpReady) {
      if (!fitsBefore(deadline, REQUEST_TIMEOUT_MS)) {
        throw new AgilelynxError('internal', `Profile「${profile.name}」启动后 CDP 未就绪，剩余时间不足以重试`, hintFor('internal'));
      }
      await client.stop(profile.id);
      try {
        started = await start();
      } catch (e) {
        kernelHint(e, spec);
        throw e;
      }
    }
    if (!started.cdpReady || !started.cdpEndpoint) {
      throw new AgilelynxError('internal', `Profile「${profile.name}」启动后 CDP 仍未就绪（已重试一次）`, hintFor('internal'));
    }
    return { ...started, cdpEndpoint: started.cdpEndpoint };
  } catch (e) {
    await stop();
    throw e;
  }
}

/**
 * Per-worker session, package spec §3.1–§3.2. `playwrightHeadless` is Playwright's own `headless`
 * option: the fallback browser uses it when `agilelynx.headless` is unset, so a CI machine without
 * a display (the usual place the app is missing) still runs.
 */
export async function openWorkerSession(
  opts: AgilelynxConfig,
  parallelIndex: number,
  configDir: string,
  playwrightHeadless = true,
  project?: string,
  workerIndex?: number,
): Promise<WorkerSession> {
  const loaded = await loadEnvSpec(envSpecArg(opts), configDir);
  const checkpoint = readCheckpointChoice(process.env[CHECKPOINT_ENV]);
  if (checkpoint && checkpoint.kind !== 'protected' && checkpoint.kind !== 'ordinary') throw checkpointError(`checkpoint_run_${checkpoint.kind}`);
  if (checkpoint && (loaded.spec.version !== 1 || project === undefined)) throw checkpointError('checkpoint_unavailable');
  try {
    return await openAgilelynxSession(opts, parallelIndex, loaded, project, workerIndex, checkpoint);
  } catch (e) {
    if (checkpoint || loaded.spec.version === 2 || opts.fallback !== 'playwright' || !fallbackEligible(e)) throw e;
    return openFallbackSession(loaded.spec, loaded.absPath, opts.headless ?? playwrightHeadless);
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
  { spec, absPath, text }: Awaited<ReturnType<typeof loadEnvSpec>>,
  project?: string,
  workerIndex?: number,
  checkpointChoice?: CheckpointChoice,
): Promise<WorkerSession> {
  const dir = resolveAppDataDir(opts.appDataDir);
  const checkpointDeadline = performance.now() + CHECKPOINT_WAIT_MS;
  const client = checkpointChoice ? await AppClient[checkpointForClient](dir, checkpointDeadline) : await AppClient.connect(dir);
  const associationDeadline = checkpointChoice ? checkpointDeadline : performance.now() + CAPTURE_ASSOCIATION_MS;
  const candidate = project === undefined ? undefined : await reporterRunBinding(project, client.apiVersion, associationDeadline, !!checkpointChoice);
  const binding = candidate && client.apiVersion >= 3 ? candidate : undefined;
  const digest = envSpecDigest(text);
  const matchesSource = candidate?.appDataDir === dir && candidate.envSpecDigest === digest;
  if (binding && !matchesSource) {
    throw new AgilelynxError('env_spec_invalid', 'worker 的应用目录或 Env Spec 已偏离运行登记', hintFor('env_spec_invalid'));
  }
  const checkpoint = checkpointChoice && matchesSource ? candidate?.checkpoint : undefined;
  if (checkpointChoice && (!checkpoint || (checkpointChoice.kind === 'protected') !== (checkpoint.decision === 'protected') ||
      (checkpoint.decision === 'protected' && !binding))) throw checkpointError('checkpoint_run_required');
  const scope = await client.workspace(spec, binding?.contextId ?? undefined);
  const grant = spec.version === 1 && matchesSource ? candidate?.capture?.grant : undefined;
  const capture = grant && workerIndex !== undefined && candidate?.captureState && candidate.capture
    ? await client[captureForClient](candidate.captureState, scope, candidate.capture.discoveryStamp, associationDeadline) : undefined;
  const reference = spec.profiles[parallelIndex];
  if (reference === undefined) {
    throw new AgilelynxError(
      'env_spec_invalid',
      `workers 数超过 Env Spec 的 profiles 数（需要至少 ${parallelIndex + 1} 个）`,
      hintFor('env_spec_invalid'),
    );
  }
  const profile = (await (scope ?? client).profiles()).find((p) =>
    typeof reference === 'string' ? p.name === reference : p.id === reference.id);
  if (!profile) {
    const label = typeof reference === 'string' ? reference : reference.id;
    throw new AgilelynxError('profile_not_found', `应用里没有匹配「${label}」的 Profile`, hintFor('profile_not_found'));
  }
  const profileName = profile.name;
  if (checkpoint?.decision === 'protected' && checkpoint.profileIds[parallelIndex] !== profile.id)
    throw checkpointError('checkpoint_run_profiles');
  if (profile.kernelMajor !== spec.kernelMajor) {
    throw new AgilelynxError(
      'profile_kernel_mismatch',
      `Profile「${profileName}」的浏览器内核是 M${profile.kernelMajor}，Env Spec 要求 M${spec.kernelMajor}`,
      hintFor('profile_kernel_mismatch'),
    );
  }

  const extended = capture && grant && workerIndex !== undefined ? {
    client: capture, launch: { captureId: grant.authorization.captureId, runId: grant.runId,
      project: grant.project, parallelIndex, workerIndex }, expiresAt: grant.authorization.expiresAt,
  } : undefined;
  const checkpointStart = checkpoint ? {
    client: await client[checkpointForClient](scope, associationDeadline, checkpoint.discoveryStamp),
    protected: checkpoint.decision === 'protected',
  } : undefined;
  const opened = await startSessionProfile(client, scope, profile, spec, opts.headless ?? false,
    binding ? { runId: binding.runId, project: binding.project, parallelIndex } : undefined, warn, extended, checkpointStart);
  const { started } = opened;

  let browser: Browser | undefined;
  const close = async (): Promise<void> => {
    try {
      await browser?.close();
    } catch (e) {
      warn(`断开 CDP 连接失败：${errMsg(e)}`);
    }
    await opened.stop();
  };

  // From here on the profile is running: every failure goes through close().
  try {
    for (const w of started.warnings ?? []) warn(w);

    const baseline = opts.freshStorage
      ? await fetchBaseline(opened.getBaseline, absPath, spec.version === 2 ? profile.id : profileName)
      : undefined;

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

    const session: WorkerSession = {
      mode: 'agilelynx',
      spec,
      specPath: absPath,
      profileName,
      profileId: profile.id,
      ...(opened.profileUsageId !== undefined ? { profileUsageId: opened.profileUsageId } : {}),
      ...(binding ? { runId: binding.runId } : {}),
      ...(scope ? { accountContextId: scope.contextId } : {}),
      context,
      browser,
      kernelBuild: started.kernelBuild,
      // Dev-registered kernels report '' (or nothing): the live browser knows its own version.
      chromiumVersion: started.chromiumVersion || browser.version(),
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
    if (spec.version === 1 && project !== undefined) {
      const raw = rawTraceBinding({ appDataDir: dir, envSpecDigest: digest, contextId: scope?.contextId ?? null,
        runId: binding?.runId }, project);
      if (raw) rawTraceBindings.set(session, raw);
    }
    if (capture && grant && opened.captureUsage && opened.captureEvidence && workerIndex !== undefined) {
      const { captureUsage: usage, captureEvidence: proof } = opened;
      const verify = (deadline: number) => capture.confirmUsage(profile.id, proof, started.cdpEndpoint, usage, deadline);
      bindCaptureWorker(session, capture.worker(grant, usage, parallelIndex, workerIndex, verify,
        candidate?.capture?.fileSources === true), started.cdpEndpoint);
    }
    return session;
  } catch (e) {
    await close();
    throw e;
  }
}

/** Shared fixture/CLI startup. API3 cleanup can release only the claim created by this start. */
export async function startSessionProfile(
  client: AppClient, scope: ScopedClient | undefined, profile: ScopedProfile, spec: ScenarioSpec, headless: boolean,
  binding?: RunBinding, say = warn,
  capture?: { client: FailureCaptureClient; launch: Omit<CaptureLaunch, 'launchId'>; expiresAt: number },
  checkpoint?: { client: CheckpointTransport; protected: boolean },
) {
  const body = startBodyFor(spec, headless);
  const nextLaunch = () => capture?.client.active() && Math.floor(Date.now() / 1000) < capture.expiresAt
    ? { client: capture.client, launch: { ...capture.launch, launchId: randomUUID() },
      deadline: performance.now() + START_TIMEOUT_MS } : undefined;
  const quietly = async (stop: () => Promise<void>): Promise<void> => {
    try {
      await stop();
    } catch (e) {
      say(`停止 Profile「${profile.name}」失败：${errMsg(e)}`);
    }
  };
  if (scope) {
    const launched = nextLaunch();
    const started = await scope.start(profile.id, body, binding, launched, checkpoint).catch((error: unknown) => {
      kernelHint(error, spec);
      throw error;
    });
    return {
      started,
      captureUsage: launched ? captureUsage((started as StartResult & { failureCapture?: unknown }).failureCapture) : undefined,
      captureEvidence: launched ? { launchId: launched.launch.launchId, instanceId: started.instanceId, claimId: started.claimId } : undefined,
      profileUsageId: started.profileUsageId,
      getBaseline: () => scope.getBaseline(profile.id, started),
      stop: (waitForSync = false) => waitForSync
        ? scope.stop(profile.id, started, true)
        : quietly(() => scope.stop(profile.id, started)),
    };
  }
  const stop = () => quietly(() => client.stop(profile.id));
  let acceptedUsage: ReturnType<typeof captureUsage>;
  let captureEvidence: CaptureLaunchEvidence | undefined;
  const start = async (): Promise<StartResult> => {
    acceptedUsage = undefined;
    captureEvidence = undefined;
    const launched = nextLaunch();
    if (launched) {
      try {
        const request = { ...body, failureCapture: launched.launch };
        const result = await launched.client.launchRequest<StartResult & { failureCapture?: unknown }>('POST',
          `/profiles/${encodeURIComponent(profile.id)}/start`, request, launched.deadline);
        acceptedUsage = captureUsage(result?.failureCapture);
        captureEvidence = { request };
        return result;
      } catch (error) {
        if (!(error instanceof CaptureLaunchNotSent)) throw error;
      }
    }
    return checkpoint
      ? checkpoint.client.profileRequest('POST', `/profiles/${encodeURIComponent(profile.id)}/start`, body, performance.now() + START_TIMEOUT_MS)
      : client.start(profile.id, body);
  };
  const started = await startProfileReady(client, profile, body, spec, stop, { warn: say, start });
  return { started, profileUsageId: undefined, captureUsage: acceptedUsage, captureEvidence, getBaseline: () => client.getBaseline(profile.id), stop };
}

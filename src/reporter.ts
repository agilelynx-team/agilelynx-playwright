import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { readFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { AppClient, type NewRun, type RunPatch, type Signal } from './client.js';
import { resolveAppDataDir } from './discovery.js';
import { loadEnvSpec } from './env-spec.js';
import { AgilelynxError } from './errors.js';
import type { MetaBody } from './meta.js';
import { warn } from './session.js';

const FLUSH_COUNT = 50;
const FLUSH_INTERVAL_MS = 2000;
const END_TIMEOUT_MS = 5000;
const MAX_BATCH = 500;
const MAX_BATCH_BYTES = 2 * 1024 * 1024;
const MAX_ERROR_BYTES = 4096;

type RunClient = Pick<AppClient, 'createRun' | 'patchRun' | 'postSignals'>;

export interface ReporterOptions {
  /** Signals buffered before a flush (default 50). */
  flushCount?: number;
  /** Max wait before a flush (default 2000 ms). */
  flushIntervalMs?: number;
  /** Upper bound for everything `onEnd` waits for (default 5000 ms). */
  endTimeoutMs?: number;
  /** Test seam: how to reach the app. */
  connect?: (appDataDir: string) => Promise<RunClient>;
}

/** Cut `s` to at most `maxBytes` UTF-8 bytes without splitting a character. */
export function truncateUtf8(s: string, maxBytes: number): string {
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= maxBytes) return s;
  let cut = maxBytes;
  while (cut > 0 && (buf[cut]! & 0xc0) === 0x80) cut -= 1; // back up to a character start
  return buf.subarray(0, cut).toString('utf8');
}

/** Split into POST bodies of at most 500 signals and 2 MiB. */
export function chunkSignals(signals: Signal[]): Signal[][] {
  const out: Signal[][] = [];
  let cur: Signal[] = [];
  let bytes = 0;
  const overhead = 64; // {"signals":[ ... ]} and separators
  for (const s of signals) {
    const n = Buffer.byteLength(JSON.stringify(s)) + 1;
    if (cur.length > 0 && (cur.length >= MAX_BATCH || bytes + n + overhead > MAX_BATCH_BYTES)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(s);
    bytes += n;
  }
  if (cur.length > 0) out.push(cur);
  return out;
}

function readPackageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const errText = (e: unknown): string => {
  if (e instanceof AgilelynxError) return e.hint ? `${e.message}（${e.hint}）` : e.message;
  return e instanceof Error ? e.message : String(e);
};

function parseMeta(result: TestResult): MetaBody | undefined {
  const a = result.attachments.find((x) => x.name === 'agilelynx-meta');
  if (!a?.body) return undefined;
  try {
    const m = JSON.parse(a.body.toString('utf8')) as MetaBody;
    return typeof m === 'object' && m !== null ? m : undefined;
  } catch {
    return undefined;
  }
}

/** Registers the run with the Agilelynx app and reports one signal per finished test. Never alters the exit code. */
export default class AgilelynxReporter implements Reporter {
  readonly #flushCount: number;
  readonly #flushMs: number;
  readonly #endMs: number;
  readonly #connect: (dir: string) => Promise<RunClient>;
  readonly #registered = new Set<string>();
  readonly #metaSeen = new Set<string>();
  #client: RunClient | undefined;
  #runId: string | undefined;
  #suite: Suite | undefined;
  #rootDir = '';
  #buf: Signal[] = [];
  #seq = 0;
  #timer: NodeJS.Timeout | undefined;
  #chain: Promise<void> = Promise.resolve();
  #postWarned = false;

  constructor(options: ReporterOptions = {}) {
    this.#flushCount = options.flushCount ?? FLUSH_COUNT;
    this.#flushMs = options.flushIntervalMs ?? FLUSH_INTERVAL_MS;
    this.#endMs = options.endTimeoutMs ?? END_TIMEOUT_MS;
    this.#connect = options.connect ?? ((dir) => AppClient.connect(dir));
  }

  printsToStdio(): boolean {
    return false;
  }

  async onBegin(config: FullConfig, suite: Suite): Promise<void> {
    this.#suite = suite;
    this.#rootDir = config.rootDir;
    try {
      const projects: NewRun['projects'] = [];
      let appDataDir: string | undefined;
      let seenOption = false;
      // config.projects lists every configured project; the root suite holds only those being run (--project).
      const running = new Set(suite.suites.map((s) => s.project()?.name));
      for (const p of config.projects) {
        if (!running.has(p.name)) continue;
        const opt = (p.use as { agilelynx?: { envSpec?: string; appDataDir?: string } }).agilelynx;
        if (!opt) continue;
        if (!seenOption) {
          seenOption = true;
          appDataDir = opt.appDataDir;
        }
        const configDir = config.configFile ? dirname(config.configFile) : process.cwd();
        const arg = process.env['AGILELYNX_ENV'] || opt.envSpec;
        if (!arg) {
          throw new AgilelynxError('env_spec_invalid', `project「${p.name}」未配置 Env Spec`, '设置 use.agilelynx.envSpec 或环境变量 AGILELYNX_ENV');
        }
        const { spec, absPath } = await loadEnvSpec(arg, configDir);
        projects.push({
          project: p.name,
          envSpecPath: absPath,
          envSpec: spec,
          kernelMajor: spec.kernelMajor,
          profiles: spec.profiles,
          mode: 'agilelynx',
        });
      }
      if (projects.length === 0) return;
      const client = await this.#connect(resolveAppDataDir(appDataDir));
      const id = await client.createRun({
        workers: config.workers,
        playwrightVersion: config.version,
        packageVersion: readPackageVersion(),
        projects,
      });
      this.#client = client;
      this.#runId = id;
      for (const p of projects) this.#registered.add(p.project);
    } catch (e) {
      warn(`未登记本次运行：${errText(e)}`);
    }
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    if (!this.#runId) return;
    const project = test.parent.project()?.name;
    if (project === undefined || !this.#registered.has(project)) return;
    const meta = parseMeta(result);
    if (meta && !this.#metaSeen.has(project)) {
      this.#metaSeen.add(project);
      const entry: NonNullable<RunPatch['projects']>[number] = { project };
      if (typeof meta.kernelBuild === 'number') entry.kernelBuild = meta.kernelBuild;
      if (typeof meta.chromiumVersion === 'string') entry.chromiumVersion = meta.chromiumVersion;
      if (meta.mode === 'agilelynx' || meta.mode === 'fallback') entry.mode = meta.mode;
      this.#enqueue(() => this.#client!.patchRun(this.#runId!, { projects: [entry] }), '补报内核信息失败');
    }
    const message = result.error?.message;
    const signal: Signal = {
      seq: this.#seq++,
      testId: test.id,
      titlePath: test.titlePath(),
      file: relative(this.#rootDir, test.location.file).split('\\').join('/'),
      line: test.location.line,
      project,
      status: result.status,
      expectedStatus: test.expectedStatus,
      durationMs: result.duration,
      retry: result.retry,
      parallelIndex: result.parallelIndex,
      profileName: meta?.profileName ?? null,
      errorMessage: message === undefined ? null : truncateUtf8(stripVTControlCharacters(message), MAX_ERROR_BYTES),
      consoleErrors: typeof meta?.consoleErrors === 'number' ? meta.consoleErrors : null,
      failedRequests: typeof meta?.failedRequests === 'number' ? meta.failedRequests : null,
      attachments: result.attachments
        .filter((a) => a.name !== 'agilelynx-meta' && a.path)
        .map((a) => ({ name: a.name, path: a.path!, contentType: a.contentType })),
    };
    this.#buf.push(signal);
    if (this.#buf.length >= this.#flushCount) this.#flush();
    else if (!this.#timer) {
      this.#timer = setTimeout(() => this.#flush(), this.#flushMs);
      this.#timer.unref();
    }
  }

  async onEnd(result: FullResult): Promise<undefined> {
    if (!this.#runId) return undefined;
    this.#flush();
    const totals = { passed: 0, failed: 0, flaky: 0, skipped: 0 };
    for (const t of this.#suite?.allTests() ?? []) {
      const project = t.parent.project()?.name;
      if (project === undefined || !this.#registered.has(project)) continue;
      switch (t.outcome()) {
        case 'expected': totals.passed += 1; break;
        case 'unexpected': totals.failed += 1; break;
        case 'flaky': totals.flaky += 1; break;
        default: totals.skipped += 1;
      }
    }
    const patch: RunPatch = { status: result.status, endedAt: Math.floor(Date.now() / 1000), totals };
    this.#enqueue(() => this.#client!.patchRun(this.#runId!, patch), '登记运行结果失败');
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.#endMs);
      timer.unref();
    });
    try {
      if ((await Promise.race([this.#chain.then(() => 'done' as const), timedOut])) === 'timeout') {
        warn(`向应用补报运行结果超过 ${this.#endMs} ms，已放弃`);
      }
    } finally {
      clearTimeout(timer);
    }
    return undefined;
  }

  #flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#buf.length === 0) return;
    const batch = this.#buf;
    this.#buf = [];
    for (const chunk of chunkSignals(batch)) {
      this.#enqueue(() => this.#client!.postSignals(this.#runId!, chunk), '上报用例信号失败', true);
    }
  }

  /** Run `fn` after everything queued before it. A failure warns (signals: once) and never propagates. */
  #enqueue(fn: () => Promise<unknown>, what: string, once = false): void {
    this.#chain = this.#chain.then(async () => {
      try {
        await fn();
      } catch (e) {
        if (once && this.#postWarned) return;
        if (once) this.#postWarned = true;
        warn(`${what}：${errText(e)}`);
      }
    });
  }
}

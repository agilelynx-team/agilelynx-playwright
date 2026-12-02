import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { AppClient, type NewRun, type RunPatch, type Signal } from './client.js';
import { resolveAppDataDir } from './discovery.js';
import { isUuid, loadEnvSpec, type EnvSpecV2, type ScenarioSpec } from './env-spec.js';
import { AgilelynxError } from './errors.js';
import type { MetaBody } from './meta.js';
import { createReporterBridge, envSpecDigest, type ReporterRunBinding } from './run-binding.js';
import { CAPTURE_ASSOCIATION_MS, CAPTURE_REF_NAME, captureForClient, isCaptureId, isCaptureLabel, readCaptureRef,
  type CaptureAuthorization, type CaptureRef, type FailureCaptureClient } from './failure-capture.js';
import type { AttachmentApproval, AttachmentRegistration, ScopedClient, TeamRun, TeamSignal } from './scoped-client.js';
import { warn } from './session.js';

const FLUSH_COUNT = 50;
const FLUSH_INTERVAL_MS = 2000;
const END_TIMEOUT_MS = 5000;
const MAX_BATCH = 500;
const MAX_BATCH_BYTES = 2 * 1024 * 1024;
const MAX_ERROR_BYTES = 4096;

type RunClient = Pick<AppClient, 'createRun' | 'patchRun' | 'postSignals'>;
type ProjectInput = { name: string; dir: string; spec: ScenarioSpec; absPath: string; digest: string };
type RegisteredRun = {
  client: Pick<RunClient, 'postSignals' | 'patchRun'>;
  scope?: ScopedClient;
  id: string;
  team: boolean;
  approvals: AttachmentApproval[];
  nextSeq: number;
  accepting: boolean;
  capture?: { client: FailureCaptureClient; authorization: CaptureAuthorization };
};
type PendingSignal = { run: RegisteredRun; signal: Signal | TeamSignal; registrations: AttachmentRegistration[]; capture?: CaptureRef };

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
export function chunkSignals<T extends { seq: number }>(signals: T[], maxCount = MAX_BATCH): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let bytes = 0;
  const overhead = 64; // {"signals":[ ... ]} and separators
  for (const s of signals) {
    const n = Buffer.byteLength(JSON.stringify(s)) + 1;
    if (cur.length > 0 && (cur.length >= maxCount || bytes + n + overhead > MAX_BATCH_BYTES)) {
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

function inside(root: string, path: string): boolean {
  const r = relative(root, path);
  return !isAbsolute(r) && r !== '..' && !r.startsWith(`..${sep}`);
}

function approvedPath(path: string, approvals: AttachmentApproval[]): AttachmentApproval | undefined {
  if (!isAbsolute(path)) return undefined;
  return approvals.find((a) => a?.kind === 'file' && isUuid(a.approvedRootId) && a.path === path) ??
    approvals.find((a) => a?.kind === 'root' && isUuid(a.approvedRootId) && typeof a.path === 'string' &&
      isAbsolute(a.path) && inside(a.path, path));
}

function personalProject(project: ProjectInput): NewRun['projects'][number] {
  if (project.spec.version !== 1) throw new AgilelynxError('app_too_old', '应用尚未启用团队工作区 API3', '更新并启用应用的团队工作区能力');
  return {
    project: project.name, envSpecPath: project.absPath, envSpec: project.spec,
    kernelMajor: project.spec.kernelMajor, profiles: project.spec.profiles, mode: 'agilelynx',
  };
}

function groupBy<K, V>(values: V[], key: (value: V) => K): Map<K, V[]> {
  const groups = new Map<K, V[]>();
  for (const value of values) {
    const k = key(value);
    const group = groups.get(k);
    if (group) group.push(value);
    else groups.set(k, [value]);
  }
  return groups;
}

/** Registers the run with the Agilelynx app and reports one signal per finished test. Never alters the exit code. */
export default class AgilelynxReporter implements Reporter {
  readonly #flushCount: number;
  readonly #flushMs: number;
  readonly #endMs: number;
  readonly #connect: (dir: string) => Promise<RunClient>;
  readonly #useBridge: boolean;
  readonly #registered = new Map<string, RegisteredRun>();
  readonly #metaSeen = new Set<string>();
  #suite: Suite | undefined;
  #rootDir = '';
  #buf: PendingSignal[] = [];
  #timer: NodeJS.Timeout | undefined;
  #chain: Promise<void> = Promise.resolve();
  #captureChain: Promise<void> = Promise.resolve();
  #endDeadline = Infinity;
  #postWarned = false;
  #bindingWarned = false;
  #bridge: ReturnType<typeof createReporterBridge> | undefined;

  constructor(options: ReporterOptions = {}) {
    this.#flushCount = options.flushCount ?? FLUSH_COUNT;
    this.#flushMs = options.flushIntervalMs ?? FLUSH_INTERVAL_MS;
    this.#endMs = Math.min(options.endTimeoutMs ?? END_TIMEOUT_MS, END_TIMEOUT_MS);
    this.#connect = options.connect ?? ((dir) => AppClient.connect(dir));
    this.#useBridge = options.connect === undefined;
  }

  printsToStdio(): boolean {
    return false;
  }

  async onBegin(config: FullConfig, suite: Suite): Promise<void> {
    const grantId = process.env.AGILELYNX_FAILURE_CAPTURE_GRANT;
    delete process.env.AGILELYNX_FAILURE_CAPTURE_GRANT;
    const captureDeadline = performance.now() + CAPTURE_ASSOCIATION_MS;
    this.#clearBindings();
    this.#registered.clear();
    this.#metaSeen.clear();
    this.#postWarned = false;
    this.#bindingWarned = false;
    this.#suite = suite;
    this.#rootDir = config.rootDir;
    this.#endDeadline = Infinity;
    this.#captureChain = Promise.resolve();
    let bridge: ReturnType<typeof createReporterBridge> | undefined;
    const bindings: ReporterRunBinding[] = [];
    let captureTarget: { client: AppClient; run: RegisteredRun; projects: ProjectInput[] } | undefined;
    try {
      if (this.#useBridge) this.#bridge = bridge = createReporterBridge(isCaptureId(grantId));
      const projects: ProjectInput[] = [];
      // config.projects lists every configured project; the root suite holds only those being run (--project).
      const running = new Set(suite.suites.map((s) => s.project()?.name));
      for (const p of config.projects) {
        if (!running.has(p.name)) continue;
        const opt = (p.use as { agilelynx?: { envSpec?: string; appDataDir?: string } }).agilelynx;
        if (!opt) continue;
        const configDir = config.configFile ? dirname(config.configFile) : process.cwd();
        const arg = process.env['AGILELYNX_ENV'] || opt.envSpec;
        if (!arg) {
          throw new AgilelynxError('env_spec_invalid', `project「${p.name}」未配置 Env Spec`, '设置 use.agilelynx.envSpec 或环境变量 AGILELYNX_ENV');
        }
        const { spec, absPath, text } = await loadEnvSpec(arg, configDir);
        projects.push({
          name: p.name, dir: resolveAppDataDir(opt.appDataDir), spec, absPath, digest: envSpecDigest(text),
        });
      }
      const first = projects[0];
      if (!first) return;
      const firstClient = await this.#connect(first.dir);
      const captureEligible = bridge?.captureState && firstClient instanceof AppClient &&
        projects.every((p) => p.spec.version === 1 && p.dir === first.dir) &&
        new Set(projects.map((p) => p.name)).size === projects.length;
      const payload = {
        workers: config.workers,
        playwrightVersion: config.version,
        packageVersion: readPackageVersion(),
      };
      if ((!(firstClient instanceof AppClient) || firstClient.apiVersion < 3) && projects.every((p) => p.spec.version === 1)) {
        const run = await this.#registerLegacy(firstClient, projects, payload);
        if (captureEligible) captureTarget = { client: firstClient, run, projects };
        return;
      }
      const byDir = groupBy(projects, (p) => p.dir);
      for (const [dir, group] of byDir) {
        try {
          const client = dir === first.dir ? firstClient : await this.#connect(dir);
          if (!(client instanceof AppClient) || client.apiVersion < 3) {
            const personal = group.filter((p) => p.spec.version === 1);
            if (personal.length > 0) await this.#registerLegacy(client, personal, payload);
            if (personal.length !== group.length) warn('未登记团队运行：应用尚未启用团队工作区 API3');
            continue;
          }
          const byScope = groupBy(group, (p) => p.spec.version === 1 ? '' : `${p.spec.workspaceId}/${p.spec.groupId}`);
          for (const scoped of byScope.values()) {
            const spec = scoped[0]!.spec;
            try {
              const scope = (await client.workspace(spec))!;
              const body: NewRun | TeamRun = spec.version === 1
                ? { ...payload, projects: scoped.map(personalProject) }
                : {
                  ...payload, scenarioId: null, scenarioRevision: null,
                  projects: scoped.map((p) => ({
                    project: p.name, kernelMajor: p.spec.kernelMajor, envSpec: p.spec as EnvSpecV2, mode: 'agilelynx',
                  })),
                };
              const { id, approvedRoots } = await scope.registerRun(body);
              const run: RegisteredRun = {
                id, client: scope, scope, team: spec.version === 2, approvals: approvedRoots, nextSeq: 0, accepting: true,
              };
              if (captureEligible && scoped.length === projects.length && spec.version === 1) {
                captureTarget = { client, run, projects };
              }
              for (const p of scoped) {
                this.#registered.set(p.name, run);
                bindings.push({ project: p.name, appDataDir: dir, envSpecDigest: p.digest, contextId: scope.contextId, runId: id });
              }
            } catch (e) {
              warn(`未登记本次运行：${errText(e)}`);
            }
          }
        } catch (e) {
          warn(`未登记本次运行：${errText(e)}`);
        }
      }
    } catch (e) {
      warn(`未登记本次运行：${errText(e)}`);
    } finally {
      try {
        if (captureTarget && isCaptureId(grantId) && bridge?.captureState)
          await this.#authorizeCapture(captureTarget, grantId, bridge.captureState, captureDeadline, bindings);
        bridge?.publish(bindings);
      } catch (error) {
        warn(`未传递本次运行关联：${errText(error)}`);
      }
    }
  }

  async #authorizeCapture(target: { client: AppClient; run: RegisteredRun; projects: ProjectInput[] }, grantId: string,
    state: NonNullable<ReturnType<typeof createReporterBridge>['captureState']>, deadline: number,
    bindings: ReporterRunBinding[]): Promise<void> {
    const { client, run, projects } = target;
    const eligible = projects.filter(({ name }) => isCaptureLabel(name));
    if (!eligible.length || performance.now() >= deadline) return;
    const capture = await client[captureForClient](state, run.scope, undefined, deadline);
    const authorization = await capture?.authorize(run.id, grantId, deadline);
    if (!capture || !authorization || performance.now() >= deadline || !run.accepting) return;
    run.capture = { client: capture, authorization };
    for (const { name, dir, digest } of eligible) {
      const value = { grant: { runId: run.id, project: name, authorization }, discoveryStamp: capture.discoveryStamp };
      const existing = bindings.find((binding) => binding.project === name);
      if (existing) existing.capture = value;
      else bindings.push({ project: name, appDataDir: dir, envSpecDigest: digest, contextId: null, runId: run.id, capture: value });
    }
  }

  async #registerLegacy(client: RunClient, projects: ProjectInput[], payload: Omit<NewRun, 'projects'>): Promise<RegisteredRun> {
    const id = await client.createRun({ ...payload, projects: projects.map(personalProject) });
    const run: RegisteredRun = { id, client, team: false, approvals: [], nextSeq: 0, accepting: true };
    for (const p of projects) this.#registered.set(p.name, run);
    return run;
  }

  #clearBindings(): void {
    try {
      this.#bridge?.close();
    } catch (error) {
      warn(`清理运行关联失败：${errText(error)}`);
    }
    this.#bridge = undefined;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const project = test.parent.project()?.name;
    if (project === undefined) return;
    const run = this.#registered.get(project);
    if (!run) return;
    const meta = parseMeta(result);
    if (run.scope && (meta?.accountContextId !== run.scope.contextId || meta.runId !== run.id) &&
        (run.team || meta?.mode !== 'fallback')) {
      if (!this.#bindingWarned) warn('部分用例缺少当前运行关联，已跳过这些用例的上报');
      this.#bindingWarned = true;
      return;
    }
    if (meta && !this.#metaSeen.has(project)) {
      this.#metaSeen.add(project);
      const entry: NonNullable<RunPatch['projects']>[number] = { project };
      if (typeof meta.kernelBuild === 'number') entry.kernelBuild = meta.kernelBuild;
      if (typeof meta.chromiumVersion === 'string') entry.chromiumVersion = meta.chromiumVersion;
      if (meta.mode === 'agilelynx' || (!run.team && meta.mode === 'fallback')) entry.mode = meta.mode;
      this.#enqueue(run, () => run.client.patchRun(run.id, { projects: [entry] }), '补报内核信息失败');
    }
    const message = result.error?.message;
    const capture = this.#readCapture(run, project, test, result);
    const attachments = result.attachments
      .filter((a) => a.name !== 'agilelynx-meta' && a.name !== CAPTURE_REF_NAME && a.path)
      .map((a) => ({ name: a.name, path: a.path!, contentType: a.contentType }));
    const file = relative(this.#rootDir, test.location.file).split('\\').join('/');
    const common: Omit<Signal, 'attachments'> = {
      seq: run.nextSeq++,
      testId: test.id,
      titlePath: test.titlePath(),
      file: run.team && (!file || !inside(this.#rootDir, test.location.file)) ? null : file,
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
    };
    const registrations: AttachmentRegistration[] = [];
    const signal: Signal | TeamSignal = run.team ? {
      ...common,
      profileUsageId: meta?.runId === run.id && isUuid(meta.profileUsageId) ? meta.profileUsageId : null,
      attachments: attachments.map(({ name, path, contentType }) => {
        const attachmentId = randomUUID();
        const approval = approvedPath(path, run.approvals);
        if (approval) registrations.push({ attachmentId, path, approvedRootId: approval.approvedRootId, signalSeq: common.seq });
        return { attachmentId, name: name || 'attachment', mediaType: contentType || 'application/octet-stream' };
      }),
    } : { ...common, attachments };
    this.#buf.push({ run, signal, registrations, capture });
    if (this.#buf.length >= this.#flushCount) this.#flush();
    else if (!this.#timer) {
      this.#timer = setTimeout(() => this.#flush(), this.#flushMs);
      this.#timer.unref();
    }
  }

  #readCapture(run: RegisteredRun, project: string, test: TestCase, result: TestResult): CaptureRef | undefined {
    if (!run.capture?.client.active()) return undefined;
    const ref = readCaptureRef(result.attachments);
    if (!ref || ref.runId !== run.id || ref.captureId !== run.capture.authorization.captureId) return undefined;
    const attempt = ref.attempt;
    if (attempt.project !== project || attempt.testId !== test.id || attempt.retry !== result.retry ||
        attempt.parallelIndex !== result.parallelIndex || attempt.workerIndex !== result.workerIndex ||
        attempt.status !== result.status || attempt.expectedStatus !== test.expectedStatus) return undefined;
    return ref;
  }

  async onEnd(result: FullResult): Promise<undefined> {
    this.#endDeadline = performance.now() + this.#endMs;
    if (this.#registered.size === 0) {
      this.#clearBindings();
      return undefined;
    }
    this.#flush();
    const totalsByRun = new Map([...new Set(this.#registered.values())].map((run) => [
      run, { passed: 0, failed: 0, flaky: 0, skipped: 0 },
    ]));
    for (const t of this.#suite?.allTests() ?? []) {
      const project = t.parent.project()?.name;
      const run = project === undefined ? undefined : this.#registered.get(project);
      const totals = run && totalsByRun.get(run);
      if (!totals) continue;
      switch (t.outcome()) {
        case 'expected': totals.passed += 1; break;
        case 'unexpected': totals.failed += 1; break;
        case 'flaky': totals.flaky += 1; break;
        default: totals.skipped += 1;
      }
    }
    const endedAt = Math.floor(Date.now() / 1000);
    for (const [run, totals] of totalsByRun) {
      this.#enqueue(run, () => run.client.patchRun(run.id, { status: result.status, endedAt, totals }), '登记运行结果失败');
    }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, this.#endDeadline - performance.now()));
      timer.unref();
    });
    let reportDone = false;
    const all = this.#chain.then(() => {
      reportDone = true;
      return this.#captureChain;
    });
    try {
      if ((await Promise.race([all.then(() => 'done' as const), timedOut])) === 'timeout' && !reportDone) {
        warn(`向应用补报运行结果超过 ${this.#endMs} ms，已放弃`);
      }
    } finally {
      clearTimeout(timer);
      for (const run of totalsByRun.keys()) run.accepting = false;
      this.#clearBindings();
    }
    return undefined;
  }

  #flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#buf.length === 0) return;
    const batch = this.#buf;
    this.#buf = [];
    for (const [run, entries] of groupBy(batch, (entry) => entry.run)) {
      const bySeq = new Map(entries.map((entry) => [entry.signal.seq, entry]));
      for (const chunk of chunkSignals(entries.map((entry) => entry.signal), run.team ? FLUSH_COUNT : MAX_BATCH)) {
        this.#enqueue(run, async () => {
          if (!run.scope) await run.client.postSignals(run.id, chunk as Signal[]);
          else await run.scope.postSignals(run.id, chunk);
          for (const signal of chunk) {
            const entry = bySeq.get(signal.seq);
            if (entry?.capture && run.capture && run.accepting) {
              const client = run.capture.client;
              const ref = entry.capture;
              this.#captureChain = this.#captureChain.then(async () => {
                if (run.accepting) await client.bind(ref, signal.seq, this.#endDeadline);
              });
            }
            for (const attachment of entry?.registrations ?? []) {
              if (!run.accepting) return;
              try {
                await run.scope!.registerAttachment(run.id, attachment);
              } catch (error) {
                warn(`登记测试附件失败：${errText(error)}`);
              }
            }
          }
        }, '上报用例信号失败', true);
      }
    }
  }

  /** Run `fn` after everything queued before it. A failure warns (signals: once) and never propagates. */
  #enqueue(run: RegisteredRun, fn: () => Promise<unknown>, what: string, once = false): void {
    this.#chain = this.#chain.then(async () => {
      if (!run.accepting) return;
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

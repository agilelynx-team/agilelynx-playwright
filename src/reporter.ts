import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { AppClient, type NewRun, type RunPatch, type Signal } from './client.js';
import { resolveAppDataDir } from './discovery.js';
import { isUuid, loadEnvSpec, type EnvSpecV2, type ScenarioSpec } from './env-spec.js';
import { AgilelynxError } from './errors.js';
import type { MetaBody } from './meta.js';
import { createReporterBridge, envSpecDigest, type ReporterRunBinding } from './run-binding.js';
import { CAPTURE_ASSOCIATION_MS, CAPTURE_REF_NAME, captureForClient, isCaptureId, isCaptureLabel, readCaptureRef,
  type CaptureAuthorization, type CaptureRef, type FailureCaptureClient } from './failure-capture.js';
import { CHECKPOINT_ENV, CHECKPOINT_WAIT_MS, checkpointError, checkpointForClient, prepareCheckpointRun, readCheckpointChoice,
  type CheckpointChoice, type CheckpointStart, type CheckpointTransport } from './checkpoint-run.js';
import type { AttachmentApproval, AttachmentRegistration, ScopedClient, TeamRun, TeamSignal } from './scoped-client.js';
import { warn } from './session.js';
import { digestFailureFile } from './file-source-artifact.js';
import { readFailureFiles } from './file-source-record.js';
import { RAW_TRACE_FILE_MS, rawTraceAttempt, rawTraceForClient, type RawTraceAttempt, type RawTraceClient,
  type RawTraceSignalBatch } from './raw-trace-client.js';
import { RAW_TRACE_PROOF, readRawTraceProof } from './raw-trace-proof.js';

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
  capture?: { client: FailureCaptureClient; authorization: CaptureAuthorization; fileSources: boolean };
  checkpoint?: CheckpointTransport;
  rawTrace?: RawTraceClient;
};
type SourceAttachments = readonly TestResult['attachments'][number][];
type RawTraceSource = { attempt: RawTraceAttempt; proof: NonNullable<ReturnType<typeof readRawTraceProof>> };
type PendingSignal = { run: RegisteredRun; signal: Signal | TeamSignal; registrations: AttachmentRegistration[];
  capture?: CaptureRef; sourceAttachments?: SourceAttachments; rawTrace?: RawTraceSource };
let checkpointChoiceConsumed = false;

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
export function chunkSignals<T extends { seq: number }>(signals: T[], maxCount = MAX_BATCH,
  extensionBytes: (signal: T) => number = () => 0): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let bytes = 0;
  const overhead = 64; // {"signals":[ ... ]} and separators
  for (const s of signals) {
    const n = Buffer.byteLength(JSON.stringify(s)) + 1 + extensionBytes(s);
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
  #fileSourceChain: Promise<void> = Promise.resolve();
  #rawTraceChain: Promise<void> = Promise.resolve();
  #rawTraceAbort = new AbortController();
  #endDeadline = Infinity;
  #postWarned = false;
  #bindingWarned = false;
  #bridge: ReturnType<typeof createReporterBridge> | undefined;
  #checkpointAbort?: AbortController;
  #pendingCheckpoint?: { runId: string; transport: CheckpointTransport };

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
    let captureDeadline = performance.now() + CAPTURE_ASSOCIATION_MS;
    const checkpointText = process.env[CHECKPOINT_ENV];
    const checkpointDeadline = performance.now() + CHECKPOINT_WAIT_MS;
    this.#checkpointAbort = checkpointText !== undefined ? new AbortController() : undefined;
    this.#pendingCheckpoint = undefined;
    this.#clearBindings();
    this.#registered.clear();
    this.#metaSeen.clear();
    this.#postWarned = false;
    this.#bindingWarned = false;
    this.#suite = suite;
    this.#rootDir = config.rootDir;
    this.#endDeadline = Infinity;
    this.#captureChain = Promise.resolve();
    this.#fileSourceChain = Promise.resolve();
    this.#rawTraceAbort.abort();
    this.#rawTraceAbort = new AbortController();
    this.#rawTraceChain = Promise.resolve();
    let bridge: ReturnType<typeof createReporterBridge> | undefined;
    const bindings: ReporterRunBinding[] = [];
    let captureTarget: { client: AppClient; run: RegisteredRun; projects: ProjectInput[] } | undefined;
    let checkpointFailure: string | undefined;
    try {
      if (this.#useBridge) this.#bridge = bridge = createReporterBridge(isCaptureId(grantId));
      if (checkpointText !== undefined && (checkpointChoiceConsumed || !bridge)) throw checkpointError('checkpoint_run_authorization');
      if (checkpointText !== undefined) checkpointChoiceConsumed = true;
      const checkpoint = readCheckpointChoice(checkpointText);
      if (checkpoint && checkpoint.kind !== 'protected' && checkpoint.kind !== 'ordinary')
        throw checkpointError(`checkpoint_run_${checkpoint.kind}`);
      const projects: ProjectInput[] = [];
      // config.projects lists every configured project; the root suite holds only those being run (--project).
      const running = new Set(suite.suites.map((s) => s.project()?.name));
      for (const p of config.projects) {
        if (!running.has(p.name)) continue;
        const opt = (p.use as { agilelynx?: { envSpec?: string; appDataDir?: string } }).agilelynx;
        if (!opt) {
          if (checkpoint) throw checkpointError('checkpoint_run_profiles');
          continue;
        }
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
      if (!first) {
        if (checkpoint) throw checkpointError('checkpoint_run_profiles');
        return;
      }
      const firstClient = checkpoint ? await AppClient[checkpointForClient](first.dir, checkpointDeadline, this.#checkpointAbort!.signal)
        : await this.#connect(first.dir);
      const captureEligible = bridge?.captureState && firstClient instanceof AppClient &&
        projects.every((p) => p.spec.version === 1 && p.dir === first.dir) &&
        new Set(projects.map((p) => p.name)).size === projects.length;
      const payload = {
        workers: config.workers,
        playwrightVersion: config.version,
        packageVersion: readPackageVersion(),
      };
      if (checkpoint) {
        if (new Set(projects.map((p) => p.name)).size !== projects.length ||
            projects.some((p) => p.spec.version !== 1 || p.dir !== first.dir)) throw checkpointError('checkpoint_run_profiles');
        if (!(firstClient instanceof AppClient)) throw checkpointError('checkpoint_unavailable');
        const run = await this.#registerCheckpoint(firstClient, projects, payload, checkpoint, checkpointDeadline, bindings);
        if (captureEligible) {
          captureDeadline = Math.min(checkpointDeadline, performance.now() + CAPTURE_ASSOCIATION_MS);
          captureTarget = { client: firstClient, run, projects };
        }
        return;
      }
      if ((!(firstClient instanceof AppClient) || firstClient.apiVersion < 3) && projects.every((p) => p.spec.version === 1)) {
        const run = await this.#registerLegacy(firstClient, projects, payload, bindings);
        if (captureEligible) captureTarget = { client: firstClient, run, projects };
        return;
      }
      const byDir = groupBy(projects, (p) => p.dir);
      for (const [dir, group] of byDir) {
        try {
          const client = dir === first.dir ? firstClient : await this.#connect(dir);
          if (!(client instanceof AppClient) || client.apiVersion < 3) {
            const personal = group.filter((p) => p.spec.version === 1);
            if (personal.length > 0) await this.#registerLegacy(client, personal, payload, bindings);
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
              if (!run.team) await this.#beginRawTrace(client, run);
              if (captureEligible && scoped.length === projects.length && spec.version === 1) {
                captureTarget = { client, run, projects };
              }
              for (const p of scoped) {
                this.#registered.set(p.name, run);
                bindings.push({ project: p.name, appDataDir: dir, envSpecDigest: p.digest, contextId: scope.contextId, runId: id,
                  ...(run.rawTrace && bridge ? { rawTraceKey: bridge.rawTraceKey } : {}) });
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
      if (checkpointText !== undefined) {
        checkpointFailure = e instanceof AgilelynxError ? e.code : 'checkpoint_unavailable';
        await this.#interruptCheckpoint(checkpointDeadline);
      }
      warn(`未登记本次运行：${errText(e)}`);
    } finally {
      try {
        if (captureTarget && isCaptureId(grantId) && bridge?.captureState)
          await this.#authorizeCapture(captureTarget, grantId, bridge.captureState, captureDeadline, bindings);
        bridge?.publish(bindings, checkpointFailure);
      } catch (error) {
        warn(`未传递本次运行关联：${errText(error)}`);
      }
    }
  }

  async #registerCheckpoint(client: AppClient, projects: ProjectInput[], payload: Omit<NewRun, 'projects'>,
    choice: CheckpointChoice, deadline: number, bindings: ReporterRunBinding[]): Promise<RegisteredRun> {
    const abort = this.#checkpointAbort!.signal;
    const scope = await client.workspace(projects[0]!.spec);
    const transport = await client[checkpointForClient](scope, deadline);
    const projectIds = new Map<string, string[]>();
    const body: NewRun = { ...payload, projects: projects.map(personalProject) };
    const preparationDeadline = deadline - 2_000;
    const targets = async () => {
      if (choice.kind !== 'protected') return [];
      if (!scope) throw checkpointError('checkpoint_unavailable');
      const available = await scope.profiles((method, path, body) => transport.profileRequest(method, path, body, preparationDeadline, abort));
      const selected = new Map<string, CheckpointStart>();
      const names = new Set<string>();
      for (const project of body.projects) {
        project.profiles = project.profiles.slice(0, payload.workers);
        if (project.profiles.length !== payload.workers) throw checkpointError('checkpoint_run_profiles');
        const ordered = project.profiles.map((name) => {
          const matches = available.filter((item) => item.name === name);
          if (matches.length !== 1 || matches[0]!.kernelMajor !== project.kernelMajor)
            throw checkpointError('checkpoint_run_profiles');
          const { id } = matches[0]!;
          names.add(name);
          selected.set(id, choice.starts.get(name) ?? { kind: 'current' });
          return id;
        });
        projectIds.set(project.project, ordered);
      }
      if ([...choice.starts.keys()].some((name) => !names.has(name))) throw checkpointError('checkpoint_run_profiles');
      return [...selected].map(([profileId, start]) => ({ profileId, start }));
    };
    const accepted = (runId: string) => { this.#pendingCheckpoint = { runId, transport }; };
    const ready = await prepareCheckpointRun({ request: scope ? (method, path, body, desktop, deadline, observe) =>
      transport.request(method, path, body, desktop, deadline, { cancel: abort, observe }) : undefined,
      choice, profiles: targets, run: body, accepted, deadline: preparationDeadline, signal: abort });
    let id = ready?.runId;
    if (!id && choice.kind === 'ordinary') {
      if (abort.aborted) throw checkpointError('checkpoint_run_cancelled');
      const response = await transport.request('POST', '/runs', body, false, preparationDeadline, { cancel: abort, observe: (reply) => {
        const id = (reply.body as { id?: unknown } | null)?.id;
        if (reply.status === 201 && isUuid(id)) accepted(id);
      } });
      const created = (response.body as { id?: unknown } | null)?.id;
      if (response.status !== 201 || !isUuid(created)) throw checkpointError('checkpoint_run_required');
      id = created;
      accepted(id);
      warn('已明确选择不带存档保护或指定起点继续');
    }
    if (!id || abort.aborted || performance.now() >= deadline) throw checkpointError('checkpoint_run_cancelled');
    const run: RegisteredRun = { id, client: scope ?? client, scope, team: false, approvals: [], nextSeq: 0,
      accepting: true, checkpoint: transport };
    await this.#beginRawTrace(client, run);
    for (const p of projects) {
      this.#registered.set(p.name, run);
      bindings.push({ project: p.name, appDataDir: p.dir, envSpecDigest: p.digest, contextId: scope?.contextId ?? null, runId: id,
        ...(run.rawTrace && this.#bridge ? { rawTraceKey: this.#bridge.rawTraceKey } : {}),
        checkpoint: { decision: ready?.decision ?? 'ordinaryConfirmed', discoveryStamp: transport.discoveryStamp,
          profileIds: projectIds.get(p.name) ?? [] } });
    }
    this.#pendingCheckpoint = undefined;
    return run;
  }

  async #interruptCheckpoint(deadline: number): Promise<void> {
    const pending = this.#pendingCheckpoint;
    if (!pending) return;
    this.#pendingCheckpoint = undefined;
    try { await pending.transport.patch(pending.runId, { status: 'interrupted', endedAt: Math.floor(Date.now() / 1000) }, deadline); }
    catch { warn('未能确认原运行的中断登记'); }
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
    const fileSources = await capture.probeFileSources(deadline);
    run.capture = { client: capture, authorization, fileSources };
    for (const { name, dir, digest } of eligible) {
      const value = { grant: { runId: run.id, project: name, authorization }, discoveryStamp: capture.discoveryStamp,
        ...(fileSources ? { fileSources: true as const } : {}) };
      const existing = bindings.find((binding) => binding.project === name);
      if (existing) existing.capture = value;
      else bindings.push({ project: name, appDataDir: dir, envSpecDigest: digest, contextId: null, runId: run.id, capture: value });
    }
  }

  async #beginRawTrace(client: AppClient, run: RegisteredRun): Promise<void> {
    const bridge = this.#bridge;
    if (!bridge || !isUuid(run.id)) return;
    const trace = await client[rawTraceForClient](run.id, run.scope);
    if (!trace) return;
    run.rawTrace = trace;
    void trace.probe(this.#rawTraceAbort.signal).then(ready => {
      if (ready && run.accepting) bridge.enableRawTrace(run.id);
    }).catch(() => trace.close());
  }

  async #registerLegacy(client: RunClient, projects: ProjectInput[], payload: Omit<NewRun, 'projects'>,
    bindings: ReporterRunBinding[]): Promise<RegisteredRun> {
    const id = await client.createRun({ ...payload, projects: projects.map(personalProject) });
    const run: RegisteredRun = { id, client, team: false, approvals: [], nextSeq: 0, accepting: true };
    if (client instanceof AppClient) await this.#beginRawTrace(client, run);
    if (run.rawTrace && this.#bridge) for (const p of projects) {
      if (p.dir !== projects[0]!.dir) continue;
      bindings.push({ project: p.name, appDataDir: p.dir, envSpecDigest: p.digest, contextId: null, runId: id,
        rawTraceKey: this.#bridge.rawTraceKey });
    }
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
      .filter((a) => a.name !== 'agilelynx-meta' && a.name !== CAPTURE_REF_NAME && a.name !== RAW_TRACE_PROOF && a.path)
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
    const sourceAttachments = capture && run.capture?.fileSources ?
      result.attachments.filter(({ name }) => name === 'trace' || name === 'screenshot').map((attachment) => ({ ...attachment })) : undefined;
    let rawTrace: RawTraceSource | undefined;
    if (run.rawTrace?.ready && this.#bridge) {
      const attempt = rawTraceAttempt({ testId: test.id, project, retry: result.retry, parallelIndex: result.parallelIndex,
        workerIndex: result.workerIndex, status: result.status, expectedStatus: test.expectedStatus });
      const proof = attempt && readRawTraceProof(this.#bridge.rawTraceKey, run.id, attempt, result.attachments);
      if (attempt && proof) rawTrace = { attempt, proof };
    }
    this.#buf.push({ run, signal, registrations, capture, sourceAttachments, rawTrace });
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
    this.#checkpointAbort?.abort();
    if (this.#registered.size === 0) {
      this.#rawTraceAbort.abort();
      await this.#interruptCheckpoint(this.#endDeadline);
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
      const patch = { status: result.status, endedAt, totals };
      this.#enqueue(run, () => run.checkpoint ? run.checkpoint.patch(run.id, patch, this.#endDeadline) : run.client.patchRun(run.id, patch), '登记运行结果失败');
    }
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, this.#endDeadline - performance.now()));
      timer.unref();
    });
    let reportDone = false;
    const all = this.#chain.then(() => {
      reportDone = true;
      return Promise.all([this.#captureChain.then(() => this.#fileSourceChain), this.#rawTraceChain]);
    });
    try {
      if ((await Promise.race([all.then(() => 'done' as const), timedOut])) === 'timeout' && !reportDone) {
        warn(`向应用补报运行结果超过 ${this.#endMs} ms，已放弃`);
      }
    } finally {
      clearTimeout(timer);
      this.#rawTraceAbort.abort();
      for (const run of totalsByRun.keys()) {
        run.accepting = false;
        run.rawTrace?.close();
      }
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
      const workerBytes = (signal: Signal | TeamSignal) => {
        const source = bySeq.get(signal.seq)?.rawTrace;
        return source ? 15 + String(source.attempt.workerIndex).length : 0;
      };
      for (const chunk of chunkSignals(entries.map((entry) => entry.signal), run.team ? FLUSH_COUNT : MAX_BATCH, workerBytes)) {
        this.#enqueue(run, async () => {
          const workers = new Map<number, number>();
          for (const signal of chunk) {
            const source = bySeq.get(signal.seq)?.rawTrace;
            if (source && performance.now() < this.#endDeadline)
              workers.set(signal.seq, source.attempt.workerIndex);
          }
          const rawTrace: RawTraceSignalBatch | undefined = run.rawTrace && workers.size ?
            { trace: run.rawTrace, workers, sent: new Set(), cancel: this.#rawTraceAbort.signal,
              beforeDeadline: () => run.accepting && performance.now() < this.#endDeadline } : undefined;
          const extension: [] | [RawTraceSignalBatch] = rawTrace ? [rawTrace] : [];
          if (!run.scope) await run.client.postSignals(run.id, chunk as Signal[], ...extension);
          else await run.scope.postSignals(run.id, chunk, ...extension);
          for (const signal of chunk) {
            const entry = bySeq.get(signal.seq);
            if (entry?.rawTrace && rawTrace?.sent.has(signal.seq)) {
              const source = entry.rawTrace;
              const cancel = this.#rawTraceAbort.signal;
              this.#rawTraceChain = this.#rawTraceChain.then(
                () => this.#registerRawTrace(rawTrace.trace, signal.seq, source, cancel)).catch(() => {});
            }
            if (entry?.capture && run.capture && run.accepting) {
              const client = run.capture.client;
              const ref = entry.capture;
              const sourceAttachments = entry.sourceAttachments;
              this.#captureChain = this.#captureChain.then(async () => {
                if (!run.accepting || !await client.bind(ref, signal.seq, this.#endDeadline) || !sourceAttachments?.length) return;
                this.#fileSourceChain = this.#fileSourceChain
                  .then(() => this.#registerFileSources(run, client, ref, signal.seq, sourceAttachments))
                  .catch(() => {});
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

  async #registerRawTrace(client: RawTraceClient, seq: number, source: RawTraceSource, cancel: AbortSignal): Promise<void> {
    if (!client.ready || cancel.aborted) return;
    const { proof, attempt } = source;
    const deadline = performance.now() + RAW_TRACE_FILE_MS;
    const digest = await digestFailureFile(proof.path, proof.pin, 'trace', Math.min(deadline, this.#endDeadline),
      proof.producer, proof.testTrace, cancel);
    if (digest?.kind === 'trace') await client.register(attempt, seq, digest, Math.min(deadline, this.#endDeadline), cancel);
  }

  async #registerFileSources(run: RegisteredRun, client: FailureCaptureClient, ref: CaptureRef, seq: number,
    attachments: SourceAttachments): Promise<void> {
    const state = this.#bridge?.captureState;
    if (!state || !run.accepting || !client.active()) return;
    const sources = await readFailureFiles(state, ref, attachments, this.#endDeadline);
    if (!sources) return;
    for (const source of sources.files) {
      if (!run.accepting || !client.active()) return;
      const deadline = Math.min(sources.deadline, this.#endDeadline);
      const digest = await digestFailureFile(source.path, source.pin, source.kind, deadline, source.producer, source.testTrace);
      if (!digest || !run.accepting) continue;
      if (digest.kind === 'screenshot' && digest.sha256 !== source.expectedSha256) continue;
      if (digest.kind === 'trace' && !source.testTrace) {
        if (!source.originalTrace) continue;
        const original = await digestFailureFile(join(dirname(dirname(source.path)), 'trace.zip'), source.originalTrace,
          'trace', Math.min(deadline, this.#endDeadline), source.producer);
        if (original?.sha256 !== digest.sha256 || original.bytes !== digest.bytes) continue;
      }
      if (run.accepting) await client.registerFileSource(ref, seq, digest, Math.min(deadline, this.#endDeadline));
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

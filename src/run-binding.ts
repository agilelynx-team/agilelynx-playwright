import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isUuid } from './env-spec.js';
import { CAPTURE_ASSOCIATION_MS, CaptureRunState, isCaptureId, isWorkerGrant, type WorkerGrant } from './failure-capture.js';
import { checkpointError, validateCheckpointBinding, type CheckpointBinding } from './checkpoint-run.js';

// Playwright may fork workers while asynchronous reporter registration is pending.
const RUN_BINDINGS_ENV = 'AGILELYNX_REPORTER_BINDINGS_FILE';
const CAPTURE_BINDINGS_FILE = 'capture-bindings.json';

export interface ReporterRunBinding {
  project: string;
  appDataDir: string;
  envSpecDigest: string;
  contextId: string | null;
  runId: string;
  capture?: { grant: WorkerGrant; discoveryStamp: string; fileSources?: true };
  checkpoint?: CheckpointBinding;
  rawTraceKey?: string;
}

export const envSpecDigest = (text: string): string => createHash('sha256').update(text).digest('hex');
type RawTraceTarget = Pick<ReporterRunBinding, 'appDataDir' | 'envSpecDigest' | 'contextId'> & { runId?: string };
const rawTraceMarker = (dir: string, runId: string): string => join(dir, `raw-trace-${runId}.ready`);

export function rawTraceBinding(target: RawTraceTarget, project: string) {
  const file = process.env[RUN_BINDINGS_ENV];
  if (!file) return undefined;
  return async (signal: AbortSignal): Promise<{ key: string; runId: string } | undefined> => {
    const bindings = JSON.parse(await readFile(file, { encoding: 'utf8', signal })) as ReporterRunBinding[];
    if (!Array.isArray(bindings)) return undefined;
    const matches = bindings.filter(binding => binding?.project === project);
    const item = matches[0];
    if (matches.length !== 1 || typeof item?.rawTraceKey !== 'string' || !/^[0-9a-f]{64}$/.test(item.rawTraceKey) || !isUuid(item.runId) ||
        item.appDataDir !== target.appDataDir || item.envSpecDigest !== target.envSpecDigest ||
        item.contextId !== target.contextId || (target.contextId !== null && item.runId !== target.runId)) return undefined;
    const dir = dirname(file);
    await access(rawTraceMarker(dir, item.runId));
    signal.throwIfAborted();
    return { key: item.rawTraceKey, runId: item.runId };
  };
}

export function createReporterBridge(optIn = false) {
  const dir = mkdtempSync(join(tmpdir(), 'agilelynx-run-'));
  const file = join(dir, optIn ? CAPTURE_BINDINGS_FILE : 'bindings.json');
  const staged = join(dir, 'bindings.tmp');
  let closed = false;
  process.env[RUN_BINDINGS_ENV] = file;
  return {
    rawTraceKey: randomBytes(32).toString('hex'),
    captureState: optIn ? captureStateFor(file) : undefined,
    enableRawTrace(runId: string): void {
      if (!closed && isUuid(runId)) writeFileSync(rawTraceMarker(dir, runId), '', { mode: 0o600, flag: 'wx' });
    },
    publish(bindings: ReporterRunBinding[], failure?: string): void {
      if (closed) return;
      writeFileSync(staged, JSON.stringify(failure === undefined ? bindings : { failure }), { mode: 0o600 });
      renameSync(staged, file);
    },
    close(): void {
      if (closed) return;
      closed = true;
      if (process.env[RUN_BINDINGS_ENV] === file) delete process.env[RUN_BINDINGS_ENV];
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function captureStateFor(file: string): CaptureRunState {
  return new CaptureRunState(join(dirname(file), 'capture-disabled'));
}

export async function reporterRunBinding(project: string, apiVersion = 3,
  deadline = performance.now() + CAPTURE_ASSOCIATION_MS, checkpoint = false): Promise<(ReporterRunBinding & { captureState?: CaptureRunState }) | undefined> {
  const file = process.env[RUN_BINDINGS_ENV];
  if (!file) return undefined;
  const hasCapture = basename(file) === CAPTURE_BINDINGS_FILE;
  if (apiVersion < 3 && !hasCapture && !checkpoint) return undefined;
  do {
    try {
      const bindings = JSON.parse(await readFile(file, 'utf8')) as ReporterRunBinding[] | { failure?: unknown };
      if (!Array.isArray(bindings)) {
        if (checkpoint && typeof bindings?.failure === 'string' && /^[a-z_]+$/.test(bindings.failure)) throw checkpointError(bindings.failure);
        return undefined;
      }
      const matches = bindings.filter((entry) => entry?.project === project);
      const entry = matches.find((item) => typeof item.appDataDir === 'string' && typeof item.envSpecDigest === 'string' &&
        (apiVersion >= 3 ? isUuid(item.contextId) && isUuid(item.runId) : item.contextId === null && isCaptureId(item.runId)));
      if (!entry) return undefined;
      if (checkpoint && (matches.length !== 1 || !validateCheckpointBinding(entry.checkpoint) || performance.now() >= deadline)) return undefined;
      const capture = entry.capture;
      const captureState = capture && hasCapture ? captureStateFor(file) : undefined;
      if (matches.length !== 1 || !captureState?.active() || !capture || !isWorkerGrant(capture.grant) ||
          capture.grant.runId !== entry.runId || capture.grant.project !== project ||
          typeof capture.discoveryStamp !== 'string' || performance.now() >= deadline) {
        return apiVersion >= 3 || checkpoint ? { ...entry, capture: undefined } : undefined;
      }
      return { ...entry, captureState };
    } catch (error) {
      if (checkpoint && error instanceof Error && error.name === 'AgilelynxError') throw error;
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return undefined;
      await delay(25);
    }
  } while (performance.now() < deadline);
  return undefined;
}

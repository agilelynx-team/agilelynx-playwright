import { createHash } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isUuid } from './env-spec.js';
import { CAPTURE_ASSOCIATION_MS, CaptureRunState, isCaptureId, isWorkerGrant, type WorkerGrant } from './failure-capture.js';

// Playwright may fork workers while asynchronous reporter registration is pending.
const RUN_BINDINGS_ENV = 'AGILELYNX_REPORTER_BINDINGS_FILE';
const CAPTURE_BINDINGS_FILE = 'capture-bindings.json';

export interface ReporterRunBinding {
  project: string;
  appDataDir: string;
  envSpecDigest: string;
  contextId: string | null;
  runId: string;
  capture?: { grant: WorkerGrant; discoveryStamp: string };
}

export const envSpecDigest = (text: string): string => createHash('sha256').update(text).digest('hex');

export function createReporterBridge(optIn = false) {
  const dir = mkdtempSync(join(tmpdir(), 'agilelynx-run-'));
  const file = join(dir, optIn ? CAPTURE_BINDINGS_FILE : 'bindings.json');
  const staged = join(dir, 'bindings.tmp');
  let closed = false;
  process.env[RUN_BINDINGS_ENV] = file;
  return {
    captureState: optIn ? captureStateFor(file) : undefined,
    publish(bindings: ReporterRunBinding[]): void {
      if (closed) return;
      writeFileSync(staged, JSON.stringify(bindings), { mode: 0o600 });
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
  deadline = performance.now() + CAPTURE_ASSOCIATION_MS): Promise<(ReporterRunBinding & { captureState?: CaptureRunState }) | undefined> {
  const file = process.env[RUN_BINDINGS_ENV];
  if (!file) return undefined;
  const hasCapture = basename(file) === CAPTURE_BINDINGS_FILE;
  if (apiVersion < 3 && !hasCapture) return undefined;
  do {
    try {
      const bindings = JSON.parse(await readFile(file, 'utf8')) as ReporterRunBinding[];
      const matches = bindings.filter((entry) => entry?.project === project);
      const entry = matches.find((item) => typeof item.appDataDir === 'string' && typeof item.envSpecDigest === 'string' &&
        (apiVersion >= 3 ? isUuid(item.contextId) && isUuid(item.runId) : item.contextId === null && isCaptureId(item.runId)));
      if (!entry) return undefined;
      const capture = entry.capture;
      const captureState = capture && hasCapture ? captureStateFor(file) : undefined;
      if (matches.length !== 1 || !captureState?.active() || !capture || !isWorkerGrant(capture.grant) ||
          capture.grant.runId !== entry.runId || capture.grant.project !== project ||
          typeof capture.discoveryStamp !== 'string' || performance.now() >= deadline) {
        return apiVersion >= 3 ? { ...entry, capture: undefined } : undefined;
      }
      return { ...entry, captureState };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return undefined;
      await delay(25);
    }
  } while (performance.now() < deadline);
  return undefined;
}

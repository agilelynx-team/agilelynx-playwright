import { createHash } from 'node:crypto';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isUuid } from './env-spec.js';

// Playwright may fork workers while asynchronous reporter registration is pending.
const RUN_BINDINGS_ENV = 'AGILELYNX_REPORTER_BINDINGS_FILE';

export interface ReporterRunBinding {
  project: string;
  appDataDir: string;
  envSpecDigest: string;
  contextId: string;
  runId: string;
}

export const envSpecDigest = (text: string): string => createHash('sha256').update(text).digest('hex');

export function createReporterBridge() {
  const dir = mkdtempSync(join(tmpdir(), 'agilelynx-run-'));
  const file = join(dir, 'bindings.json');
  const staged = join(dir, 'bindings.tmp');
  let closed = false;
  process.env[RUN_BINDINGS_ENV] = file;
  return {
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

export async function reporterRunBinding(project: string): Promise<ReporterRunBinding | undefined> {
  const file = process.env[RUN_BINDINGS_ENV];
  if (!file) return undefined;
  const deadline = performance.now() + 5_000;
  do {
    try {
      const bindings = JSON.parse(await readFile(file, 'utf8')) as ReporterRunBinding[];
      return bindings.find((entry) => entry?.project === project && isUuid(entry.contextId) && isUuid(entry.runId) &&
        typeof entry.appDataDir === 'string' && typeof entry.envSpecDigest === 'string');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return undefined;
      await delay(25);
    }
  } while (performance.now() < deadline);
  return undefined;
}

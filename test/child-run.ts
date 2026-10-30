// Spawn a child `playwright test -c <config>` run and collect its JSON report (ruling R5).
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const CLI = createRequire(import.meta.url).resolve('@playwright/test/cli');

export interface ResultInfo {
  title: string;
  status: string;
  errors: string[];
  attachments: { name: string; contentType: string; path?: string; body?: string }[];
  parallelIndex: number;
  workerIndex: number;
}
export interface ChildRun {
  code: number | null;
  out: string;
  reportText: string;
  results: ResultInfo[];
}

function collect(suite: any, out: ResultInfo[]): void {
  for (const s of suite.suites ?? []) collect(s, out);
  for (const spec of suite.specs ?? []) {
    for (const t of spec.tests ?? []) {
      for (const r of t.results ?? []) {
        out.push({
          title: spec.title,
          status: r.status,
          errors: (r.errors ?? []).map((e: any) => String(e.message ?? '')),
          attachments: r.attachments ?? [],
          parallelIndex: r.parallelIndex,
          workerIndex: r.workerIndex,
        });
      }
    }
  }
}

export async function spawnPlaywright(opts: {
  config: string;
  /** Omit to run every project of the config. */
  project?: string;
  workers: number;
  outDir: string;
  reportFile: string;
  env: Record<string, string>;
}): Promise<ChildRun> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    // Drop the parent worker's own Playwright test-runner variables.
    if (v === undefined || k.startsWith('TEST_') || k.startsWith('PW_') || k === 'PLAYWRIGHT_JSON_OUTPUT_NAME') continue;
    env[k] = v;
  }
  Object.assign(env, { PLAYWRIGHT_JSON_OUTPUT_FILE: opts.reportFile, FORCE_COLOR: '0', ...opts.env });
  const args = [CLI, 'test', '-c', opts.config, ...(opts.project ? ['--project', opts.project] : []), '--workers', String(opts.workers), '--output', opts.outDir];
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => (out += d.toString()));
  const code = await new Promise<number | null>((r) => child.once('close', (c) => r(c)));
  const reportText = existsSync(opts.reportFile) ? readFileSync(opts.reportFile, 'utf8') : '{}';
  const results: ResultInfo[] = [];
  collect(JSON.parse(reportText), results);
  return { code, out, reportText, results };
}

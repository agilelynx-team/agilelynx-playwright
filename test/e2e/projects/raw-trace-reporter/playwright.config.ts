import { defineConfig, type ReporterDescription } from '@playwright/test';
import type { AgilelynxOptions } from '../../../../src/index.js';

const scenario = process.env.RAW_TRACE_FIXTURE;
const endTimeoutMs = process.env.RAW_TRACE_END_TIMEOUT_MS;
const exitReporter = process.env.RAW_TRACE_EXIT_REPORTER;
const reporter: ReporterDescription[] = [
  ['json'],
  ['../../../../src/reporter.ts', endTimeoutMs ? { endTimeoutMs: Number(endTimeoutMs) } : {}],
];
if (exitReporter) reporter.push([exitReporter]);

export default defineConfig<AgilelynxOptions>({
  testMatch: 'native.spec.ts',
  fullyParallel: true,
  retries: scenario === 'retries' ? 1 : 0,
  reporter,
  projects: [{ name: 'native' }],
  use: {
    trace: scenario === 'custom' || scenario === 'file-trace' ? 'off' : 'retain-on-failure',
    agilelynx: { envSpec: process.env.AGILELYNX_ENV!, headless: true, trace: scenario === 'file-trace' ? undefined : 'off' },
  },
});

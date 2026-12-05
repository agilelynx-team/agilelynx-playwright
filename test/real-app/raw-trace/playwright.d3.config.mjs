import { defineConfig } from '@playwright/test';

export default defineConfig({
  testMatch: 'ordinary-case.spec.mjs',
  outputDir: process.env.D3_RESULTS,
  workers: 1,
  retries: 0,
  timeout: 15_000,
  projects: [{ name: 'd3-native' }],
  reporter: [['json'], ['../timed-reporter.ts']],
  use: { trace: 'retain-on-failure', agilelynx: { envSpec: process.env.AGILELYNX_ENV, headless: true, trace: 'off' } },
});

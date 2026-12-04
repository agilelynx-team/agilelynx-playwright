import { defineConfig } from '@agilelynx/playwright';

export default defineConfig({
  testMatch: 'capture.spec.ts', fullyParallel: true, timeout: 30_000, workers: 2, retries: 1,
  outputDir: process.env.M3_TEST_OUTPUT,
  reporter: [['json'], ['./reporter.ts']],
  projects: [{ name: 'capture' }],
  use: { agilelynx: { envSpec: process.env.AGILELYNX_ENV!, headless: true }, trace: 'retain-on-failure' },
});

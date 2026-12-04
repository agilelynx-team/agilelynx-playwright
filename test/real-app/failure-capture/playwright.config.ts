import { defineConfig } from '@agilelynx/playwright';

const control = !!process.env.M3_CONTROL_RELEASE;

export default defineConfig({
  testMatch: 'capture.spec.ts', fullyParallel: true, timeout: 30_000, workers: control ? 1 : 2, retries: control ? 0 : 1,
  outputDir: process.env.M3_TEST_OUTPUT,
  reporter: [['json'], ['./reporter.ts']],
  projects: [{ name: 'capture' }],
  use: { agilelynx: { envSpec: process.env.AGILELYNX_ENV!, headless: true }, trace: 'retain-on-failure' },
});

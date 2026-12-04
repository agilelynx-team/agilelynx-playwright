import { defineConfig } from '@agilelynx/playwright';

export default defineConfig({
  testMatch: 'checkpoint.spec.ts',
  timeout: 75_000,
  workers: 1,
  retries: 0,
  outputDir: process.env.A5_OUTPUT,
  reporter: [['json'], ['./reporter.ts']],
  projects: [{ name: 'checkpoint' }],
  use: { agilelynx: { envSpec: process.env.AGILELYNX_ENV!, headless: true }, trace: 'off' },
});

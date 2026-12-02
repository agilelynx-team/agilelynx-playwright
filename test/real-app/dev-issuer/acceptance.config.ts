import { defineConfig, type AgilelynxOptions } from '@agilelynx/playwright';

export default defineConfig<AgilelynxOptions>({
  testDir: '.',
  testMatch: 'acceptance.spec.ts',
  outputDir: process.env.ISSUER_TEST_OUTPUT!,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  reporter: [['line'], ['@agilelynx/playwright/reporter']],
  use: {
    agilelynx: {
      envSpec: process.env.AGILELYNX_ENV!,
      headless: true,
      trace: 'off',
      fallback: 'error',
    },
  },
});

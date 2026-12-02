import { defineConfig, type AgilelynxOptions } from '@agilelynx/playwright';

export default defineConfig<AgilelynxOptions>({
  testMatch: 'personal.spec.ts',
  outputDir: process.env.LOCALE_TEST_OUTPUT!,
  workers: 1,
  retries: 0,
  reporter: [['line']],
  use: { agilelynx: { envSpec: process.env.AGILELYNX_ENV!, headless: true, trace: 'off', fallback: 'error' } },
});

import { defineConfig } from '@playwright/test';
import type { AgilelynxOptions } from '../../../../src/index.js';

export default defineConfig<AgilelynxOptions>({
  testDir: '.',
  testMatch: 'failure.spec.ts',
  fullyParallel: true,
  retries: 1,
  projects: process.env.M3_WIRE ? [{ name: 'capture' }] : undefined,
  reporter: [['json'], ['./order-reporter.ts'], ['../../../../src/reporter.ts']],
  use: { agilelynx: { envSpec: process.env.AGILELYNX_ENV!, headless: true, trace: 'off' } },
});

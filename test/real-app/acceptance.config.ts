import { defineConfig } from '@playwright/test';
import type { AgilelynxOptions } from '@agilelynx/playwright';

const exercise = process.env.AGILELYNX_J1_PHASE !== 'seed';

export default defineConfig<AgilelynxOptions>({
  testDir: '.',
  testMatch: 'acceptance.spec.ts',
  fullyParallel: true,
  workers: 2,
  ...(process.env.AGILELYNX_J1_MODE === 'team' ? { projects: [{ name: 'j1-acceptance' }] } : {}),
  timeout: 60_000,
  retries: 0,
  reporter: [['list'], ['json'], ...(exercise ? [['./timed-reporter.ts'] as [string]] : [])],
  use: {
    agilelynx: {
      envSpec: process.env.AGILELYNX_ENV!,
      freshStorage: exercise,
      headless: true,
      trace: 'off',
      fallback: 'error',
    },
  },
});

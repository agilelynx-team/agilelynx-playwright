// Child config for fixture scenarios. Not run by the root config: test/e2e/fixtures.spec.ts spawns
// `playwright test -c test/e2e/fixtures.config.ts --project <name>` against a fake app.
// The Env Spec path arrives via AGILELYNX_ENV (generated per run), the fake app via AGILELYNX_APP_DATA_DIR.
import { defineConfig } from '@playwright/test';
import type { AgilelynxOptions } from '../../src/index.js';

export default defineConfig<AgilelynxOptions>({
  workers: 2,
  retries: 0,
  // AGILELYNX_TEST_REPORTER=1 adds the package reporter (test/e2e/reporter.spec.ts).
  reporter: [['list'], ['json'], ...(process.env['AGILELYNX_TEST_REPORTER'] ? ([['../../src/reporter.ts']] as const) : [])],
  use: {
    // Overridden by AGILELYNX_ENV in every run.
    agilelynx: { envSpec: './not-used.env.json', headless: true },
  },
  projects: [
    { name: 'basic', testDir: './projects/basic', fullyParallel: true },
    { name: 'crash', testDir: './projects/crash' },
    { name: 'failing', testDir: './projects/failing' },
    {
      name: 'fallback',
      testDir: './projects/fallback',
      use: { agilelynx: { envSpec: './not-used.env.json', headless: true, fallback: 'playwright' } },
    },
    // agilelynx.headless unset on purpose: the fallback browser follows Playwright's own `headless`.
    {
      name: 'fallback-platform',
      testDir: './projects/fallback-platform',
      use: { agilelynx: { envSpec: './not-used.env.json', fallback: 'playwright' } },
    },
    // Same specs as basic, with Playwright's own tracing on (ruling R8: native tracing wins).
    { name: 'native-trace', testDir: './projects/basic', fullyParallel: true, use: { trace: 'on' } },
    // freshStorage scenarios (test/e2e/fresh-storage.spec.ts); site origins arrive via FIXTURE_LOCAL / FIXTURE_OTHER.
    {
      name: 'fresh',
      testDir: './projects/fresh',
      use: { agilelynx: { envSpec: './not-used.env.json', headless: true, freshStorage: true } },
    },
    { name: 'popups', testDir: './projects/popups' },
    {
      name: 'fresh-fallback',
      testDir: './projects/fallback',
      use: { agilelynx: { envSpec: './not-used.env.json', headless: true, fallback: 'playwright', freshStorage: true } },
    },
  ],
});

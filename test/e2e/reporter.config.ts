// Child config for reporter scenarios with several projects (test/e2e/reporter.spec.ts).
// `plain` has no agilelynx option and must stay out of the registered run.
import { defineConfig } from '@playwright/test';
import type { AgilelynxOptions } from '../../src/index.js';

export default defineConfig<AgilelynxOptions>({
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json'], ['../../src/reporter.ts']],
  projects: [
    { name: 'one', testDir: './projects/basic', use: { agilelynx: { envSpec: './not-used.env.json', headless: true } } },
    { name: 'two', testDir: './projects/basic', use: { agilelynx: { envSpec: './not-used.env.json', headless: true } } },
    { name: 'plain', testDir: './projects/plain' },
  ],
});

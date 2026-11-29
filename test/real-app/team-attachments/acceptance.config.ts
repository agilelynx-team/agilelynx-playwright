import { defineConfig } from '@playwright/test';
import type { AgilelynxOptions } from '@agilelynx/playwright';

const input = JSON.parse(process.env.TW1_ATTACHMENT_INPUT!);
export default defineConfig<AgilelynxOptions>({
  testMatch: 'acceptance.spec.ts',
  timeout: 90000,
  workers: 1,
  retries: 0,
  projects: [{ name: input.project }],
  use: { agilelynx: { appDataDir: input.data, envSpec: input.specFile } },
  reporter: [['json'], ['./reporter.mjs']],
});

import { defineConfig } from '@playwright/test';

const trimmed = { mode: 'retain-on-failure', sources: false, attachments: false, screenshots: false, snapshots: true };
const minimal = { ...trimmed, snapshots: false };
const configuration = {
  default: 'retain-on-failure',
  trimmed,
  minimal,
  'boxed-step': minimal,
  off: 'off',
};
const profile = process.env.NATIVE_TRACE_SPIKE_PROFILE;
if (!configuration[profile] || !process.env.NATIVE_TRACE_SPIKE_OUTPUT) throw new Error('Launch via run.mjs');

export default defineConfig({
  testMatch: 'ordinary-case.spec.mjs',
  outputDir: process.env.NATIVE_TRACE_SPIKE_OUTPUT,
  workers: 1,
  retries: 0,
  timeout: 8_000,
  reporter: 'json',
  use: { browserName: 'chromium', headless: true, trace: configuration[profile] },
});

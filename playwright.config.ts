import { defineConfig } from '@playwright/test';

// Integration tests for this repo only. test/e2e/projects/** are child-run fixtures driven by
// test/e2e/fixtures.spec.ts through test/e2e/fixtures.config.ts; never run them directly here.
export default defineConfig({
  testDir: 'test/e2e',
  testIgnore: '**/projects/**',
});

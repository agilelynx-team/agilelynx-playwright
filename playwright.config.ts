import { defineConfig } from '@playwright/test';

// Integration tests for this repo only.
export default defineConfig({
  testDir: 'test/e2e',
});

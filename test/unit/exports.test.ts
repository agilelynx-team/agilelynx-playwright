import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pw from '@playwright/test';
import { describe, expect, it } from 'vitest';
import * as pkg from '../../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const TSC = createRequire(import.meta.url).resolve('typescript/bin/tsc');

describe('package entry re-exports @playwright/test (only the import source changes)', () => {
  it('runtime: Playwright values come through, test is the extended one', () => {
    expect(pkg.devices).toBe(pw.devices);
    expect(pkg.defineConfig).toBe(pw.defineConfig);
    expect(pkg.chromium).toBe(pw.chromium);
    expect(pkg.expect).toBe(pw.expect);
    expect(pkg.test).not.toBe(pw.test);
    expect(typeof pkg.test.extend).toBe('function');
  });

  it('types: Page, Locator, devices, defineConfig import from the package entry', () => {
    const r = spawnSync(process.execPath, [TSC, '-p', join(here, '..', 'types')], { encoding: 'utf8' });
    expect(r.stdout + r.stderr).toBe('');
    expect(r.status).toBe(0);
  }, 60_000);
});

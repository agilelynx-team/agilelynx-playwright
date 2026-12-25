import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveDevIssuerSeedPath } from '../real-app/dev-issuer/seed-path.mjs';

const tempDirs: string[] = [];

function makeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'alx-seed-path-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('resolveDevIssuerSeedPath', () => {
  it('gives AGILELYNX_DEV_ISSUER_SEED_FILE highest priority and preserves empty string', () => {
    const home = makeHome();
    const primary = join(home, '.agilelogin', 'dev-ticket.key');
    mkdirSync(join(home, '.agilelogin'), { recursive: true });
    writeFileSync(primary, 'aa');

    expect(
      resolveDevIssuerSeedPath({
        env: {
          AGILELYNX_DEV_ISSUER_SEED_FILE: '/explicit/agilelynx.seed',
          POLYCHROME_TICKET_KEY_FILE: '/override/polychrome.key',
        },
        home,
      }),
    ).toBe('/explicit/agilelynx.seed');

    expect(
      resolveDevIssuerSeedPath({
        env: {
          AGILELYNX_DEV_ISSUER_SEED_FILE: '',
          POLYCHROME_TICKET_KEY_FILE: '/override/polychrome.key',
        },
        home,
      }),
    ).toBe('');
  });

  it('uses POLYCHROME_TICKET_KEY_FILE next and preserves empty string without fallback', () => {
    const home = makeHome();
    const primary = join(home, '.agilelogin', 'dev-ticket.key');
    mkdirSync(join(home, '.agilelogin'), { recursive: true });
    writeFileSync(primary, 'aa');

    expect(
      resolveDevIssuerSeedPath({
        env: { POLYCHROME_TICKET_KEY_FILE: '/override/dev.key' },
        home,
      }),
    ).toBe('/override/dev.key');

    expect(
      resolveDevIssuerSeedPath({
        env: { POLYCHROME_TICKET_KEY_FILE: '' },
        home,
      }),
    ).toBe('');
  });

  it('prefers ~/.agilelogin/dev-ticket.key over ~/.polychrome/ticket_key', () => {
    const home = makeHome();
    const primary = join(home, '.agilelogin', 'dev-ticket.key');
    const legacy = join(home, '.polychrome', 'ticket_key');
    mkdirSync(join(home, '.agilelogin'), { recursive: true });
    mkdirSync(join(home, '.polychrome'), { recursive: true });
    writeFileSync(primary, 'aa');
    writeFileSync(legacy, 'bb');

    expect(resolveDevIssuerSeedPath({ env: {}, home })).toBe(primary);
  });

  it('falls back read-only to ~/.polychrome/ticket_key without creating .agilelogin', () => {
    const home = makeHome();
    const legacy = join(home, '.polychrome', 'ticket_key');
    mkdirSync(join(home, '.polychrome'), { recursive: true });
    writeFileSync(legacy, 'bb');

    expect(resolveDevIssuerSeedPath({ env: {}, home })).toBe(legacy);
    expect(existsSync(join(home, '.agilelogin'))).toBe(false);
  });

  it('returns undefined without creating any directory when neither seed exists', () => {
    const home = makeHome();
    expect(resolveDevIssuerSeedPath({ env: {}, home })).toBeUndefined();
    expect(existsSync(join(home, '.agilelogin'))).toBe(false);
    expect(existsSync(join(home, '.polychrome'))).toBe(false);
    expect(resolveDevIssuerSeedPath({ env: {}, home: '' })).toBeUndefined();
  });
});

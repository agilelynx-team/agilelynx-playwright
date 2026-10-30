import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgilelynxError } from '../../src/errors.js';
import {
  ENV_SPEC_KEYS,
  GEOLOCATION_KEYS,
  REJECTED,
  VIEWPORT_KEYS,
  loadEnvSpec,
  validateEnvSpec,
} from '../../src/env-spec.js';

interface Vector {
  name: string;
  input: unknown;
  ok: boolean;
  errorKey?: string | null;
  errorKind?: string;
}

const vectors: Vector[] = JSON.parse(
  readFileSync(new URL('../vectors/env-spec-vectors.json', import.meta.url), 'utf8'),
);
const schema = JSON.parse(
  readFileSync(new URL('../../schema/env-spec.schema.json', import.meta.url), 'utf8'),
);

function attempt(input: unknown): AgilelynxError | null {
  try {
    validateEnvSpec(input);
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(AgilelynxError);
    return e as AgilelynxError;
  }
}

describe('vectors match validator', () => {
  it('has 41 vectors', () => expect(vectors).toHaveLength(41));
  for (const v of vectors) {
    it(v.name, () => {
      const err = attempt(v.input);
      if (v.ok) {
        expect(err).toBeNull();
        return;
      }
      expect(err).not.toBeNull();
      expect(err!.code).toBe('env_spec_invalid');
      const d = err!.details as { kind: string; key?: string };
      expect(d.kind).toBe(v.errorKind);
      expect(d.key ?? null).toBe(v.errorKey ?? null);
    });
  }
});

describe('messages', () => {
  const base = { version: 1, name: 'e', kernelMajor: 130, profiles: ['a'] };
  it('rejected keys use the table text', () => {
    for (const [k, why] of Object.entries(REJECTED)) {
      expect(attempt({ ...base, [k]: 'x' })!.message).toBe(`"${k}" 不被接受：${why}`);
    }
    expect(Object.keys(REJECTED)).toEqual([
      'userAgent', 'executablePath', 'channel', 'storageState', 'proxy', 'httpCredentials',
    ]);
  });
  it('unknown key message has no explanation text', () => {
    expect(attempt({ ...base, fingerprint: 1 })!.message).toBe('未知键 "fingerprint"');
    expect(attempt({ ...base, viewport: { width: 1, height: 1, foo: 1 } })!.message).toBe('未知键 "foo"');
  });
  it('counts name length in Unicode scalar values', () => {
    expect(attempt({ ...base, name: '😀'.repeat(64) })).toBeNull();
    expect((attempt({ ...base, name: '😀'.repeat(65) })!.details as { kind: string }).kind).toBe('range');
  });
  it('missing / type / range / version messages', () => {
    expect(attempt({ ...base, name: undefined, version: 1 })!.message).toBe('缺少必填键 "name"');
    expect(attempt({ ...base, name: 5 })!.message).toBe('"name" 应为字符串');
    expect(attempt({ ...base, name: '' })!.message).toBe('"name" 须为 1–64 个字符');
    expect(attempt({ ...base, version: 2 })!.message).toBe('version 必须为 1');
    expect(attempt([])!.message).toBe('顶层应为对象');
    expect(attempt('{nope')!.message).toMatch(/^不是合法 JSON：/);
  });
  it('hint points to the key', () => {
    expect(attempt({ ...base, locale: 'en_US' })!.hint).toContain('locale');
  });
});

describe('schema keys equal validator keys', () => {
  it('top-level', () => {
    expect([...ENV_SPEC_KEYS].sort()).toEqual(Object.keys(schema.properties).sort());
  });
  it('nested', () => {
    expect([...VIEWPORT_KEYS].sort()).toEqual(Object.keys(schema.properties.viewport.properties).sort());
    expect([...GEOLOCATION_KEYS].sort()).toEqual(Object.keys(schema.properties.geolocation.properties).sort());
  });
});

describe('loadEnvSpec', () => {
  const good = JSON.stringify({ version: 1, name: 'e', kernelMajor: 130, profiles: ['a'] });
  it('relative path resolves against config dir', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alx-'));
    mkdirSync(join(dir, 'envs'));
    writeFileSync(join(dir, 'envs', 'a.json'), good);
    const r = await loadEnvSpec('envs/a.json', dir);
    expect(r.absPath).toBe(resolve(dir, 'envs/a.json'));
    expect(r.text).toBe(good);
    expect(r.spec.name).toBe('e');
  });
  it('missing file message has absolute path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alx-'));
    const abs = resolve(dir, 'nope.json');
    await expect(loadEnvSpec('nope.json', dir)).rejects.toMatchObject({
      code: 'env_spec_invalid',
      message: `找不到 Env Spec 文件：${abs}`,
    });
  });
  it('a directory (the old demo form) is env_spec_invalid with the path and a one-file hint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alx-'));
    mkdirSync(join(dir, 'envs', 'm152-qa'), { recursive: true });
    const abs = resolve(dir, 'envs/m152-qa');
    const e = await loadEnvSpec('envs/m152-qa', dir).then(() => undefined, (x: unknown) => x);
    expect(e).toBeInstanceOf(AgilelynxError);
    expect(e).toMatchObject({ code: 'env_spec_invalid', details: { kind: 'read' } });
    expect((e as AgilelynxError).message).toContain(abs);
    expect((e as AgilelynxError).hint).toContain('单个 JSON 文件');
  });
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('an unreadable file is env_spec_invalid with the path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alx-'));
    const file = join(dir, 'locked.json');
    writeFileSync(file, good);
    chmodSync(file, 0o000);
    try {
      const e = await loadEnvSpec('locked.json', dir).then(() => undefined, (x: unknown) => x);
      expect(e).toBeInstanceOf(AgilelynxError);
      expect(e).toMatchObject({ code: 'env_spec_invalid', details: { kind: 'read' } });
      expect((e as AgilelynxError).message).toContain(resolve(dir, 'locked.json'));
      expect((e as AgilelynxError).message).toContain('EACCES');
    } finally {
      chmodSync(file, 0o600);
    }
  });
  it('bad JSON file gives kind json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'alx-'));
    writeFileSync(join(dir, 'b.json'), '{nope');
    await expect(loadEnvSpec('b.json', dir)).rejects.toMatchObject({
      code: 'env_spec_invalid',
      details: { kind: 'json' },
    });
  });
});

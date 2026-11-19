import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppClient } from '../../src/client.js';
import { main } from '../../src/cli.js';
import { AgilelynxError } from '../../src/errors.js';
import { fallbackEligible } from '../../src/session.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

const vectors = JSON.parse(readFileSync(new URL('../vectors/profile-access-v1.examples.json', import.meta.url), 'utf8'));
let fake: FakeApp;
let specPath: string;
let savedAppDataDir: string | undefined;
beforeEach(async () => {
  fake = await startFakeApp({
    ...vectors.status, profiles: vectors.compatibility.old_profiles_no_eligibility_fields.body,
  });
  specPath = join(fake.dir, 'env.json');
  writeFileSync(specPath, JSON.stringify({ version: 1, name: 'producer-vectors', kernelMajor: 152, profiles: ['saved-profile'] }));
  savedAppDataDir = process.env['AGILELYNX_APP_DATA_DIR'];
  process.env['AGILELYNX_APP_DATA_DIR'] = fake.dir;
});
afterEach(async () => {
  if (savedAppDataDir === undefined) delete process.env['AGILELYNX_APP_DATA_DIR'];
  else process.env['AGILELYNX_APP_DATA_DIR'] = savedAppDataDir;
  await fake.close();
});

async function doctor() {
  let stdout = '';
  const code = await main(['doctor', '--env', specPath], {
    stdin: new PassThrough(), stdout: { write: (s: string) => { stdout += s; } }, stderr: { write: () => {} },
  });
  expect(fake.requests.every((r) => r.method === 'GET')).toBe(true);
  return { code, stdout };
}

describe('producer profile-access p2.1 vectors', () => {
  // The target is the sixth profile: only the Personal vector permits its new start.
  const snapshots = [
    ['anonymous', 1, '2'], ['free_with_locked_profile', 1, '5'], ['personal', 0, '不限'],
    ['unknown_or_expired', 1, '未知'], ['device_ineligible', 1, '0'], ['enterprise_pending', 1, '未知'],
  ] as const;
  for (const [name, wantExit, wantLimit] of snapshots) {
    it(`${name}: consumes the full producer DTO with legacy profiles and diagnoses the target`, async () => {
      const body = vectors.snapshots[name];
      fake.respond('GET', '/profile-access', 200, body);
      const client = await AppClient.connect(fake.dir);
      expect(await client.profiles()).toEqual(vectors.compatibility.old_profiles_no_eligibility_fields.body);
      expect(await client.profileAccess()).toEqual(body);
      const r = await doctor();
      expect(r.code).toBe(wantExit);
      expect(r.stdout).toContain(`上限 ${wantLimit}`);
      expect(r.stdout.includes('✓ 新启动资格')).toBe(wantExit === 0);
    });
  }

  for (const code of ['profile_locked', 'device_ineligible', 'entitlement_unavailable', 'entitlement_changed']) {
    it(`${code}: preserves a code/message-only refusal without adding ticket details or retry`, async () => {
      const vector = vectors.errors[code];
      fake.respond('POST', '/profiles/:id/start', vector.httpStatus, vector.body);
      const client = await AppClient.connect(fake.dir);
      const error = await client.start(vectors.targetProfileId, {}).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AgilelynxError);
      expect(error).toMatchObject({ code, message: '<opaque display text>' });
      const e = error as AgilelynxError;
      expect(e.reason).toBeUndefined();
      expect(e.retryAfter).toBeUndefined();
      expect(e.details).toBeUndefined();
      expect(fallbackEligible(e)).toBe(false);
      expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
    });
  }

  it('ticket device-limit details remain separate from profile lock errors', async () => {
    const vector = vectors.errors.ticket_device_limit;
    fake.respond('POST', '/profiles/:id/start', vector.httpStatus, vector.body);
    const client = await AppClient.connect(fake.dir);
    const error = await client.start(vectors.targetProfileId, {}).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'ticket_unavailable', reason: 'payment_required', details: { deviceLimit: 1, devicesBound: 2 } });
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('409 ticket reason unauthorized is not retried as local Bearer failure', async () => {
    const vector = vectors.errors.ticket_session;
    fake.respond('POST', '/profiles/:id/start', vector.httpStatus, vector.body);
    const client = await AppClient.connect(fake.dir);
    const error = await client.start(vectors.targetProfileId, {}).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'ticket_unavailable', reason: 'unauthorized' });
    expect(fallbackEligible(error)).toBe(false);
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(1);
  });

  it('only local 401 uses the existing one-time Bearer recovery', async () => {
    const vector = vectors.errors.local_bearer;
    fake.respond('POST', '/profiles/:id/start', vector.httpStatus, vector.body);
    const client = await AppClient.connect(fake.dir);
    const error = await client.start(vectors.targetProfileId, {}).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'unauthorized' });
    expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(2);
  });

  it('identical app/API versions cannot turn the old 404 empty body into a passed diagnosis', async () => {
    const vector = vectors.compatibility.old_api2_missing_route;
    // undefined makes the fake send an actual empty body, not the JSON string "".
    fake.respond('GET', '/profile-access', vector.httpStatus, undefined);
    const client = await AppClient.connect(fake.dir);
    expect(await client.status()).toEqual(vectors.compatibility.old_api2_status);
    const r = await doctor();
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('✗ 档案启动资格');
    expect(r.stdout).toContain('404');
  });

  for (const [name, invalid] of [
    ['missing_required_field_200', true], ['future_schema_200', true],
    ['future_optional_field_200', false], ['target_absent_after_deletion_200', false],
  ] as const) {
    it(`${name}: does not infer permission from a compatible version or another profile`, async () => {
      const vector = vectors.compatibility[name];
      fake.respond('GET', '/profile-access', vector.httpStatus, vector.body);
      const client = await AppClient.connect(fake.dir);
      if (invalid) await expect(client.profileAccess()).rejects.toMatchObject({ code: 'internal' });
      else expect(await client.profileAccess()).toEqual(vector.body);
      const r = await doctor();
      expect(r.code).toBe(1);
      expect(r.stdout).not.toContain('✓ 新启动资格');
      if (name === 'target_absent_after_deletion_200') expect(r.stdout).toContain('缺少');
    });
  }
});

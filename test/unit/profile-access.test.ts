import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AppClient } from '../../src/client.js';
import { main } from '../../src/cli.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

// Complete API2 / schemaVersion 1 fixture from the app's local-api-shape contract.
const snapshot = () => ({
  schemaVersion: 1, scope: 'device_local_library', generation: 0, selectionRevision: 0,
  state: 'anonymous', limit: { kind: 'limited', value: 2 }, used: 3, reserved: 0,
  canCreate: false, selectedProfileIds: ['p-a', 'p-b'],
  profiles: [
    { id: 'p-a', selected: true, canStart: true, reason: null, occupied: false },
    { id: 'p-b', selected: true, canStart: true, reason: null, occupied: false },
    { id: 'p-c', selected: false, canStart: false, reason: 'profile_locked', occupied: false },
  ],
});

let fake: FakeApp;
let specPath: string;
let savedAppDataDir: string | undefined;
beforeEach(async () => {
  fake = await startFakeApp();
  specPath = join(fake.dir, 'env.json');
  writeFileSync(specPath, JSON.stringify({ version: 1, name: 'access', kernelMajor: 152, profiles: ['qa-a'] }));
  savedAppDataDir = process.env['AGILELYNX_APP_DATA_DIR'];
  process.env['AGILELYNX_APP_DATA_DIR'] = fake.dir;
});
afterEach(async () => {
  if (savedAppDataDir === undefined) delete process.env['AGILELYNX_APP_DATA_DIR'];
  else process.env['AGILELYNX_APP_DATA_DIR'] = savedAppDataDir;
  await fake.close();
});

async function doctor(withEnv = true) {
  let stdout = '';
  const code = await main(['doctor', ...(withEnv ? ['--env', specPath] : [])], {
    stdin: new PassThrough(), stdout: { write: (s: string) => { stdout += s; } }, stderr: { write: () => {} },
  });
  expect(fake.requests.every((r) => r.method === 'GET')).toBe(true);
  return { code, stdout };
}

describe('profile access snapshot and read-only doctor', () => {
  it('reads the complete snapshot with Bearer and ignores future extra fields', async () => {
    fake.respond('GET', '/profile-access', 200, { ...snapshot(), futureField: 'ignored' });
    const client = await AppClient.connect(fake.dir);
    expect(await client.profileAccess()).toMatchObject(snapshot());
    const req = fake.requests.find((r) => r.path === '/profile-access')!;
    expect(req.headers['authorization']).toBe(`Bearer ${fake.token}`);
    expect(fake.requests.every((r) => r.method === 'GET')).toBe(true);
  });

  it('doctor accepts an eligible target even when the library exceeds its creation limit', async () => {
    fake.respond('GET', '/profile-access', 200, snapshot());
    const r = await doctor();
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('✓ 档案启动资格');
    expect(r.stdout).toContain('已用 3');
    expect(r.stdout).toContain('上限 2');
    expect(r.stdout).toContain('qa-a');
  });

  it('doctor reports a locked target without treating occupied as permission for a new start', async () => {
    const s = snapshot();
    s.profiles[0] = { id: 'p-a', selected: false, canStart: false, reason: 'profile_locked', occupied: true };
    fake.respond('GET', '/profile-access', 200, s);
    const r = await doctor();
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('profile_locked');
    expect(r.stdout).toContain('新启动');
    expect(r.stdout).toContain('已有占位');
  });

  it('doctor without --env reports the library but does not reject unrelated locked profiles', async () => {
    fake.respond('GET', '/profile-access', 200, snapshot());
    const r = await doctor(false);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('✓ 档案启动资格');
    expect(fake.requests.some((q) => q.path === '/profiles')).toBe(false);
  });

  it('only the explicit unlimited kind is displayed as unlimited', async () => {
    fake.respond('GET', '/profile-access', 200, { ...snapshot(), state: 'authorized', limit: { kind: 'unlimited' } });
    const r = await doctor();
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('上限 不限');
  });

  for (const kind of ['unknown', 'unlimited']) {
    it(`unavailable rights with ${kind} limit never display a stale unlimited grant`, async () => {
      fake.respond('GET', '/profile-access', 200, { ...snapshot(), state: 'unavailable', limit: { kind } });
      const r = await doctor();
      expect(r.code).toBe(1);
      expect(r.stdout).toContain('✗ 档案启动资格');
      expect(r.stdout).not.toContain('上限 不限');
      expect(r.stdout).not.toContain('✓ 新启动资格');
    });
  }

  it('a recognized state with an unknown limit still fails the diagnostic', async () => {
    fake.respond('GET', '/profile-access', 200, { ...snapshot(), state: 'authorized', limit: { kind: 'unknown' } });
    const r = await doctor();
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('✗ 档案启动资格');
    expect(r.stdout).toContain('上限 未知');
    expect(r.stdout).not.toContain('✓ 新启动资格');
  });

  it('device-ineligible is a recognized zero limit, not anonymous or an unknown protocol', async () => {
    const s = { ...snapshot(), state: 'device_ineligible', limit: { kind: 'limited', value: 0 },
      canCreate: false, selectedProfileIds: [],
      profiles: snapshot().profiles.map((p) => ({ ...p, selected: false, canStart: false, reason: 'device_ineligible' })),
    };
    fake.respond('GET', '/profile-access', 200, s);
    const client = await AppClient.connect(fake.dir);
    expect(await client.profileAccess()).toMatchObject({ state: 'device_ineligible', limit: { kind: 'limited', value: 0 } });
    const r = await doctor(false);
    expect(r.code).toBe(1);
    const summary = r.stdout.split('\n').find((line) => line.includes('档案启动资格'))!;
    expect(summary).toContain('device_ineligible');
    expect(summary).toContain('上限 0');
    expect(summary).toContain('可创建 否');
    expect(summary).not.toContain('anonymous');
    expect(r.stdout).toContain('当前设备');
  });

  it('policy-pending is recognized and diagnosed separately as unknown enterprise policy', async () => {
    fake.respond('GET', '/profile-access', 200, { ...snapshot(), state: 'policy_pending', limit: { kind: 'unknown' },
      canCreate: false, selectedProfileIds: [],
      profiles: snapshot().profiles.map((p) => ({ ...p, selected: false, canStart: false, reason: 'entitlement_unavailable' })),
    });
    const client = await AppClient.connect(fake.dir);
    expect(await client.profileAccess()).toMatchObject({ state: 'policy_pending', limit: { kind: 'unknown' } });
    const r = await doctor();
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('policy_pending');
    expect(r.stdout).toContain('上限 未知');
    expect(r.stdout).toContain('企业档案策略待确定');
    expect(r.stdout).not.toContain('上限 0');
    expect(r.stdout).not.toContain('✓ 新启动资格');
  });

  for (const state of ['device_ineligible', 'policy_pending']) {
    it(`${state} never grants access from stale unlimited/canStart fields`, async () => {
      fake.respond('GET', '/profile-access', 200, { ...snapshot(), state, limit: { kind: 'unlimited' }, canCreate: true });
      const r = await doctor();
      expect(r.code).toBe(1);
      expect(r.stdout).toContain(`${state}，`);
      expect(r.stdout).not.toContain('上限 不限');
      expect(r.stdout).not.toContain('可创建 是');
      expect(r.stdout).not.toContain('✓ 新启动资格');
    });
  }

  it('a target omitted from the access response does not inherit permission from the library', async () => {
    fake.respond('GET', '/profile-access', 200, { ...snapshot(), profiles: [] });
    const r = await doctor();
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('qa-a');
    expect(r.stdout).toContain('缺少');
  });

  it('an unknown per-profile reason is not displayed as a successful new start', async () => {
    const s = snapshot();
    s.profiles[0]!.reason = 'fixture_only_future_reason';
    fake.respond('GET', '/profile-access', 200, s);
    const r = await doctor();
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('fixture_only_future_reason');
  });

  const invalid = [
    ['schema version', { schemaVersion: 2 }],
    ['scope', { scope: 'fixture_only_future_scope' }],
    ['state', { state: 'fixture_only_future_state' }],
    ['limit kind', { limit: { kind: 'fixture_only_future_limit' } }],
    ['missing limited value', { limit: { kind: 'limited' } }],
    ['null limit', { limit: null }],
    ['negative count', { used: -1 }],
    ['missing profile fields', { profiles: [{ id: 'p-a', canStart: true }] }],
    ['invalid profile boolean', { profiles: [{ ...snapshot().profiles[0], canStart: 'yes' }] }],
  ] as const;
  for (const [label, patch] of invalid) {
    it(`rejects unsupported or malformed ${label} instead of granting access`, async () => {
      fake.respond('GET', '/profile-access', 200, { ...snapshot(), ...patch });
      const client = await AppClient.connect(fake.dir);
      await expect(client.profileAccess()).rejects.toMatchObject({ code: 'internal' });
      const r = await doctor();
      expect(r.code).toBe(1);
      expect(r.stdout).toContain('✗ 档案启动资格');
      expect(r.stdout).not.toContain('上限 不限');
    });
  }

  it('old API2 without the additive route reports an unchecked qualification, not success', async () => {
    fake.respond('GET', '/profile-access', 404, {});
    const r = await doctor();
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('✗ 档案启动资格');
  });

  it('profile-access 401 remains local Bearer failure with exactly one discovery retry', async () => {
    fake.respond('GET', '/profile-access', 401, { error: { code: 'profile_locked', message: 'not a quota response' } });
    const client = await AppClient.connect(fake.dir);
    await expect(client.profileAccess()).rejects.toMatchObject({ code: 'unauthorized' });
    expect(fake.requests.filter((r) => r.path === '/profile-access')).toHaveLength(2);
  });

  it('doctor displays additive concurrency, feature flags, and grace period when present', async () => {
    fake.respond('GET', '/profile-access', 200, {
      ...snapshot(),
      state: 'authorized',
      limit: { kind: 'unlimited' },
      concurrentAutomatedUsed: 2,
      concurrentAutomatedLimit: 10,
      features: { checkpointAutoProtect: true, failureBundleExport: true, mcpAdvancedGuardrails: true },
      billingStatus: 'past_due_grace',
    });
    const r = await doctor(false);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('并发自动化 2/10');
    expect(r.stdout).toContain('自动存档保护 开启');
    expect(r.stdout).toContain('72 小时续费宽限期');
  });

  it('errorFromBody parses concurrency, feature upgrade, and team quota details', async () => {
    const { errorFromBody } = await import('../../src/errors.js');
    const conc = errorFromBody({ error: { code: 'concurrency_limit_reached', message: 'limit', active: 1, limit: 1 } }, 409);
    expect(conc.code).toBe('concurrency_limit_reached');
    expect(conc.details).toEqual({ active: 1, limit: 1 });
    expect(conc.hint).toContain('并发');

    const feat = errorFromBody({ error: { code: 'feature_requires_upgrade', message: 'upgrade', feature: 'checkpoint_auto_protect', requiredTier: 'personal' } }, 403);
    expect(feat.code).toBe('feature_requires_upgrade');
    expect(feat.details).toEqual({ feature: 'checkpoint_auto_protect', requiredTier: 'personal' });

    const lease = errorFromBody({ error: { code: 'team_lease_quota_exceeded', message: 'leases', active_leases: 5, max_concurrent_leases: 5 } }, 409);
    expect(lease.details).toEqual({ activeLeases: 5, maxConcurrentLeases: 5 });

    const storage = errorFromBody({ error: { code: 'team_storage_quota_exceeded', message: 'storage', used_bytes: 100, reserved_bytes: 50, limit_bytes: 120 } }, 409);
    expect(storage.details).toEqual({ usedBytes: 100, reservedBytes: 50, limitBytes: 120 });

    const sub = errorFromBody({ error: { code: 'team_subscription_required', message: 'sub' } }, 402);
    expect(sub.code).toBe('team_subscription_required');
  });
});

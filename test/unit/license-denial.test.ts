import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main } from '../../src/cli.js';
import { AgilelynxError } from '../../src/errors.js';
import { openWorkerSession } from '../../src/session.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

// Deliberately not a proposed app code: an old client must reject future errors too.
const denials = [
  { label: 'unknown 403', status: 403, code: 'fixture_only_unknown_denial', message: '此次操作被拒绝' },
  { label: 'unknown 500', status: 500, code: 'fixture_only_unknown_denial', message: '此次操作被拒绝' },
  { label: 'device limit', status: 402, code: 'ticket_unavailable', reason: 'payment_required', message: '账号设备数已满' },
  { label: 'new start locked', status: 402, code: 'profile_locked', message: '档案不可新启动', hintContains: '新启动' },
  { label: 'rights unavailable', status: 503, code: 'entitlement_unavailable', message: '权益不可确认', hintContains: '刷新' },
  { label: 'rights changed', status: 409, code: 'entitlement_changed', message: '权益代次已变化', hintContains: '刷新' },
  { label: 'device ineligible', status: 402, code: 'device_ineligible', message: '设备没有高级档案资格', hintContains: '当前设备' },
  { label: 'existing endpoint timeout', status: 502, code: 'kernel_timeout', message: '原端点暂不可用' },
  { label: 'endpoint process exited', status: 502, code: 'kernel_crashed', message: '复核期间进程退出' },
];

let fake: FakeApp;
let specPath: string;
let savedAppDataDir: string | undefined;

beforeEach(async () => {
  fake = await startFakeApp();
  specPath = join(fake.dir, 'env.json');
  writeFileSync(specPath, JSON.stringify({ version: 1, name: 'denial', kernelMajor: 152, profiles: ['qa-a'] }));
  savedAppDataDir = process.env['AGILELYNX_APP_DATA_DIR'];
  process.env['AGILELYNX_APP_DATA_DIR'] = fake.dir;
});

afterEach(async () => {
  if (savedAppDataDir === undefined) delete process.env['AGILELYNX_APP_DATA_DIR'];
  else process.env['AGILELYNX_APP_DATA_DIR'] = savedAppDataDir;
  await fake.close();
});

function runCli(argv: string[]) {
  let stdout = '';
  let stderr = '';
  const done = main(argv, {
    stdin: new PassThrough(),
    stdout: { write: (text: string) => { stdout += text; } },
    stderr: { write: (text: string) => { stderr += text; } },
  });
  return { done, stdout: () => stdout, stderr: () => stderr };
}

describe('license and unknown policy denials', () => {
  for (const denial of denials) {
    const error = { code: denial.code, message: denial.message, ...('reason' in denial ? { reason: denial.reason } : {}) };

    it(`${denial.label}: worker rejects once even when fallback is enabled`, async () => {
      fake.respond('POST', '/profiles/:id/start', denial.status, { error });
      let caught: unknown;
      try {
        const session = await openWorkerSession(
          { envSpec: specPath, appDataDir: fake.dir, fallback: 'playwright' }, 0, fake.dir,
        );
        // Clean up even if a regression incorrectly returned a fallback session.
        await session.close();
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(AgilelynxError);
      expect(caught).toMatchObject(error);
      if ('hintContains' in denial) expect(caught).toMatchObject({ hint: expect.stringContaining(denial.hintContains!) });
      expect(fake.requests.filter((r) => r.method === 'POST').map((r) => r.path)).toEqual(['/profiles/p-a/start']);
    });

    it(`${denial.label}: baseline save fails once without writing storage`, async () => {
      fake.respond('POST', '/profiles/:id/start', denial.status, { error });
      const run = runCli(['baseline', 'save', '--env', specPath, '--profile', 'qa-a', '--no-wait']);
      expect(await run.done).toBe(1);
      expect(run.stderr()).toContain(`${denial.code}：${denial.message}`);
      if ('hintContains' in denial) expect(run.stderr()).toContain(denial.hintContains);
      expect(run.stdout()).not.toContain('已保存基线');
      expect(fake.requests.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`))
        .toEqual(['POST /profiles/p-a/start']);
      expect(fake.baselines.size).toBe(0);
    });
  }

  it('doctor reports an unknown license error and remains read-only', async () => {
    fake.respond('GET', '/license', 403, {
      error: { code: 'fixture_only_unknown_denial', message: '无法确认授权状态' },
    });
    const run = runCli(['doctor', '--env', specPath]);
    expect(await run.done).toBe(1);
    expect(run.stdout()).toContain('✗ 授权票：无法确认授权状态');
    expect(run.stdout()).not.toContain('✓ 授权票');
    expect(fake.requests.some((r) => r.path === '/license')).toBe(true);
    expect(fake.requests.every((r) => r.method === 'GET')).toBe(true);
  });
});

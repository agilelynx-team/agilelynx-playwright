import { describe, expect, it } from 'vitest';
import { saveCommand } from '../../src/session.js';

describe('saveCommand', () => {
  it('prints a Windows 8.3 path as is (backslashes and ~ need no quoting)', () => {
    const p = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\agilelynx-fresh-qyKPQA\\spec-5.env.json';
    expect(saveCommand(p, 'qa-a')).toBe(`npx agilelynx baseline save --env ${p} --profile qa-a`);
  });

  it('prints a POSIX path as is', () => {
    expect(saveCommand('/tmp/x/spec.env.json', 'qa-a')).toBe('npx agilelynx baseline save --env /tmp/x/spec.env.json --profile qa-a');
  });

  it('double-quotes values with spaces without doubling backslashes', () => {
    expect(saveCommand('C:\\My Specs\\a.env.json', '测试 一')).toBe(
      'npx agilelynx baseline save --env "C:\\My Specs\\a.env.json" --profile "测试 一"',
    );
  });
});

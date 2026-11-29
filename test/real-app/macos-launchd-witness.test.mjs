import assert from 'node:assert/strict';
import test from 'node:test';
import { readGuardianJob } from './macos-launchd-witness.mjs';

const suffix = '0123456789abcdef0123456789abcdef';
const target = 'gui/501/com.agilelynx.team.' + suffix;
const executable = '/private/tmp/tw1/fixture-app';
const identity = { guardian: 310, target, executable };
const job = `${target} = {
  state = running
  arguments = {
    ${executable}
    --team-browser-supervisor
    /tmp/agilelynx-team.${suffix}
    312
  }
  pid = 310
}`;

test('reads the transport PID only from the expected launchd supervisor job', () => {
  assert.equal(readGuardianJob(job, identity), 312);
});

test('rejects a wrong job, leader, executable, role, or private rendezvous', () => {
  for (const replaced of [
    job.replace(target, target + '-other'),
    job.replace('pid = 310', 'pid = 311'),
    job.replace(executable, executable + '-other'),
    job.replace('--team-browser-supervisor', '--team-browser-transport'),
    job.replace('/tmp/agilelynx-team.', '/tmp/untrusted.'),
    job.replace('    312', '    310'),
  ]) {
    assert.throws(() => readGuardianJob(replaced, identity));
  }
});

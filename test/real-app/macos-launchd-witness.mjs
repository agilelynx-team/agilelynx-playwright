import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const jobLabel = /^com\.agilelynx\.team\.[a-f0-9]{32}$/;
const validPid = (value) => Number.isSafeInteger(value) && value > 1;

export function readGuardianJob(text, { target, guardian, executable }) {
  assert(text.split('\n')[0] === `${target} = {` && new RegExp(`^\\s+pid = ${guardian}$`, 'm').test(text) &&
    /^\s+state = running$/m.test(text), 'launchd did not report the owned running job');
  const args = /(?:^|\n)\s*arguments = \{\n([\s\S]*?)\n\s*\}/.exec(text)?.[1].split('\n').map((line) => line.trim());
  assert(args?.length === 4 && args[0] === executable && args[1] === '--team-browser-supervisor' &&
    /^\/tmp\/agilelynx-team\.[a-f0-9]{32}$/.test(args[2]) && /^\d+$/.test(args[3]), 'unexpected launchd guardian arguments');
  const proxy = Number(args[3]);
  assert(validPid(proxy) && proxy !== guardian, 'invalid launchd transport identity');
  return proxy;
}

export async function witnessLaunchd({ witness, app, host, browser, members, kernel }) {
  assert(validPid(host) && validPid(browser) && Array.isArray(members) && members.includes(browser) &&
    members.every(validPid) && new Set(members).size === members.length, 'invalid CDP process evidence');
  const executable = await realpath(app);
  const { stdout: pgid } = await exec('/bin/ps', ['-p', String(browser), '-o', 'pgid='], { timeout: 2500 });
  const guardian = Number(pgid.trim());
  assert(validPid(guardian) && guardian !== browser && guardian !== host, 'browser does not have a distinct launchd group');
  const { stdout: listing } = await exec('/bin/launchctl', ['list'], { timeout: 2500, maxBuffer: 262144 });
  const jobs = listing.split('\n').map((line) => line.trim().split(/\s+/))
    .filter(([pid,, label]) => Number(pid) === guardian && jobLabel.test(label));
  assert(jobs.length === 1, 'expected one active launchd label for the browser group');
  const target = `gui/${process.getuid()}/${jobs[0][2]}`;
  const { stdout: job } = await exec('/bin/launchctl', ['print', target], { timeout: 2500, maxBuffer: 32768 });
  const proxy = readGuardianJob(job, { target, guardian, executable });
  const { stdout: observed } = await exec(witness, ['--launchd', executable, ...[host, proxy, guardian, browser, ...members].map(String)],
    { timeout: 2500 });
  assert(observed === `${browser}\0${await realpath(kernel)}\0`, 'browser executable differs from the fixed kernel');
  return { guardian, proxy, target };
}

export async function launchdHasExited(witness, { guardian, target }) {
  try { await exec(witness, ['--group-empty', String(guardian)], { timeout: 2500 }); }
  catch (error) { if (error.code === 3) return false; throw error; }
  try {
    await exec('/bin/launchctl', ['print', target], { timeout: 2500, maxBuffer: 32768 });
    return false;
  } catch (error) {
    if (typeof error.code === 'number' && /Could not find service/.test(String(error.stderr))) return true;
    throw error;
  }
}

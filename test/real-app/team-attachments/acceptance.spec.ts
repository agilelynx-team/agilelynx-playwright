import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { chromium, test } from '@playwright/test';
import { uuid } from '../evidence.mjs';
import { eventually, expectStatus, fixtureBytes, fixtureInputs, localWire, negativeName, positiveName, scopeFor } from './wire.mjs';

const input = fixtureInputs();
const exec = promisify(execFile);
const options = { context: input.context };

test(input.label, async ({}, info) => {
  assert.equal(info.parallelIndex, 0, 'preview attachment worker slot');
  const run = await eventually(async () => {
    try { return JSON.parse(await readFile(input.runFile, 'utf8')); }
    catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; throw err; }
  }, Boolean, 'reporter never registered the preview run');
  const wire = await localWire(input.data);
  const scope = scopeFor(wire, input);
  const start = await scope.start(input.profile.id, { headless: true },
    { runId: run.id, project: info.project.name, parallelIndex: info.parallelIndex });
  assert(uuid.test(start.profileUsageId ?? '') && start.stateRevision === null && start.kernelBuild === 0,
    'real start did not provide correct team usage');
  const browser = await chromium.connectOverCDP(start.cdpEndpoint);
  let pid: number | undefined;
  try {
    assert(browser.version() === '152.0.7977.140' && browser.contexts().length === 1, 'unexpected real browser');
    const cdp = await browser.newBrowserCDPSession();
    try {
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
      const processes = processInfo.filter((process) => process.type === 'browser');
      assert.equal(processes.length, 1, 'expected one browser process');
      pid = processes[0]!.id;
      const args = input.supervisor ? ['--supervisor', input.supervisor] : [];
      const peer = await exec(input.witness, [...args, String(input.hostPid), String(pid)], { timeout: 3000 });
      assert(peer.stdout === `${pid}\0${input.kernel}\0`, 'owned browser executable differs from the probe');
    } finally { await cdp.detach(); }
    const page = await browser.contexts()[0]!.newPage();
    try {
      await page.goto(input.origin);
      assert.equal(await page.title(), 'TW1 local attachment fixture site');
    } finally { await page.close(); }

    const main = info.outputPath('fixture.bin');
    await writeFile(main, fixtureBytes(input.label), { mode: 0o600, flag: 'wx' });
    await info.attach(positiveName, { path: main, contentType: 'application/octet-stream' });
    const outside = join(input.scratch, 'unapproved.bin');
    await writeFile(outside, Buffer.from('synthetic outside-root control\n'), { mode: 0o600, flag: 'wx' });
    // Keep the outside path. testInfo.attach() would copy it into the approved results folder.
    info.attachments.push({ name: negativeName, path: outside, contentType: 'application/octet-stream' });
    await info.attach('agilelynx-meta', { contentType: 'application/json', body: Buffer.from(JSON.stringify({
      project: info.project.name, profileName: input.profile.name, mode: 'agilelynx',
      kernelBuild: start.kernelBuild, chromiumVersion: browser.version(), consoleErrors: 0, failedRequests: 0,
      runId: run.id, profileUsageId: start.profileUsageId, accountContextId: input.context,
    })) });
  } finally {
    await browser.close();
    const origin = `/workspaces/${input.workspaceId}/groups/${input.groupId}`;
    const stop = await wire('POST', `${origin}/profiles/${input.profile.id}/stop`, { ...options,
      body: { instanceId: start.instanceId, claimId: start.claimId } });
    const stopping = expectStatus(stop, 202, 'fixture worker stop');
    const stopped = await eventually(async () => expectStatus(await wire('GET',
      `${origin}/operations/${stopping.operationId}`, options), 200, 'fixture stop operation'),
    (operation) => operation.status !== 'pending', 'fixture stop operation did not finish');
    assert(stopped.stopped === true && stopped.error?.code === 'team_state_unsupported', 'unexpected fixture stop result');
    let closed = false;
    try { await fetch(new URL('/json/version', start.cdpEndpoint), { redirect: 'error', signal: AbortSignal.timeout(1500) }); }
    catch (err) { closed = (err as Error & { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED'; }
    assert(closed, 'browser CDP listener remains open');
  }
  await writeFile(input.workerFile, JSON.stringify({ runId: run.id, testId: info.testId, project: info.project.name,
    slot: info.parallelIndex, pid, profileId: start.profileId, instanceId: start.instanceId,
    usageId: start.profileUsageId, stateRevision: start.stateRevision, cdpClosed: true }), { mode: 0o600, flag: 'wx' });
});

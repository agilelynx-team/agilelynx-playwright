import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const sentinel = 'deliberate acceptance exit-code sentinel';

export function caseAttachment(name) {
  return `agilelynx-acceptance:${name}\n`;
}

export function verifyLiveProcesses(peers, sample, executable) {
  assert.deepEqual(peers.map(({ slot }) => slot), [0, 1], 'worker rendezvous did not contain both slots');
  const pids = peers.map(({ pid }) => pid);
  assert(pids.every((pid) => Number.isSafeInteger(pid) && pid > 0), 'CDP did not report valid browser PIDs');
  assert.equal(new Set(pids).size, 2, 'both slots used the same browser process');
  assert.equal(sample.processes.length, 2, 'both owned browsers must coexist in the process sample');
  for (const pid of pids) {
    assert.equal(sample.processes.find((row) => row.pid === pid)?.executable, executable,
      'live browser executable differs from the probed kernel');
  }
}

export async function verifyReport(expected, actual, readAttachment, { attachmentState = 'ready' } = {}) {
  assert.equal(actual.status, expected.status, 'persisted run status');
  assert.equal(actual.workers, 2, 'persisted worker count');
  assert.deepEqual(actual.totals, {
    passed: expected.cases.filter((row) => row.status === 'passed').length,
    failed: expected.cases.filter((row) => row.status === 'failed').length,
    skipped: 0, flaky: 0,
  }, 'persisted run totals');

  const team = expected.runId !== undefined;
  if (team) {
    assert.equal(actual.id, expected.runId, 'persisted run differs from the worker writer run');
    assert.equal(actual.profileUsages.length, 2, 'one actual start usage per slot');
    assert.equal(new Set(actual.profileUsages.map(({ id }) => id)).size, 2, 'duplicate start usage IDs');
    for (const item of actual.profileUsages) {
      const rows = expected.cases.filter((row) => row.parallelIndex === item.parallelIndex);
      assert.equal(rows.length, 2, 'unexpected usage slot');
      for (const row of rows) {
        assert.equal(item.id, row.profileUsageId, 'usage differs from the worker start response');
        assert.equal(item.profileId, row.profileId, 'start usage Profile');
        assert.equal(item.project, row.project, 'start usage project');
        if (row.instanceId !== undefined) assert.equal(item.instanceId, row.instanceId, 'usage instance');
        if (row.stateRevision !== undefined) assert.equal(item.stateRevision, row.stateRevision, 'usage state revision');
      }
      assert(item.stateRevision === null || typeof item.stateRevision === 'string', 'actual revision wire shape');
    }
  }

  const cases = new Map(expected.cases.map((row) => [row.testId, row]));
  assert.equal(cases.size, expected.cases.length, 'duplicate expected test ID');
  assert.equal(actual.signals.length, cases.size, 'persisted signal count');
  assert.equal(new Set(actual.signals.map(({ seq }) => seq)).size, cases.size, 'duplicate signal sequence');
  const attachments = new Set();
  for (const signal of actual.signals) {
    const row = cases.get(signal.testId);
    assert(row, 'unexpected or duplicate persisted test ID');
    cases.delete(signal.testId);
    assert.equal(signal.titlePath?.at(-1), row.title, 'persisted test title');
    for (const key of ['project', 'retry', 'parallelIndex', 'profileName', 'status', 'expectedStatus']) {
      assert.equal(signal[key], row[key], `persisted signal ${key}`);
    }
    if (team) assert.equal(signal.profileUsageId, row.profileUsageId, 'signal usage differs from the worker start response');
    const files = [row.attachment, ...(row.additionalAttachments ?? [])];
    const byName = new Map(files.map((file) => [file.name, file]));
    assert.equal(byName.size, files.length, 'duplicate Playwright attachment name within one case');
    assert.equal(signal.attachments?.length, files.length, 'persisted attachment count for test');
    for (const attachment of signal.attachments) {
      const file = byName.get(attachment.name);
      assert(file, 'unexpected or duplicate persisted attachment name');
      byName.delete(attachment.name);
      const identity = team ? attachment.attachmentId : attachment.path;
      assert(!attachments.has(identity), 'attachment reused by multiple tests');
      attachments.add(identity);
      if (team) {
        assert(uuid.test(identity), 'team attachment ID');
        assert.equal(attachment.mediaType, file.contentType, 'persisted attachment media type');
        assert.equal(attachment.signalSeq, signal.seq, 'team attachment belongs to another signal');
        if (file.attachmentId !== undefined) assert.equal(identity, file.attachmentId, 'persisted attachment declaration');
        assert.equal(attachment.syncState, attachmentState, 'team attachment availability');
      } else {
        assert.equal(identity, file.path, 'persisted attachment path');
        assert.equal(attachment.contentType, file.contentType, 'persisted attachment media type');
      }
      const content = await readAttachment(attachment, file);
      if (file === row.attachment) {
        assert.deepEqual(Buffer.from(content), Buffer.from(caseAttachment(file.name)), 'persisted synthetic attachment bytes');
      } else {
        assert.equal(createHash('sha256').update(content).digest('hex'), file.sha256, 'persisted Playwright attachment digest');
      }
    }
  }
  assert.equal(cases.size, 0, 'missing persisted tests');
}

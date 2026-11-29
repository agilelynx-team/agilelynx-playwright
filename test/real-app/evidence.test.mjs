import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyLiveProcesses, verifyReport } from './evidence.mjs';

const runId = 'cbcccdce-f406-45d9-8e26-4f70c7595703';
const expected = {
  status: 'failed',
  cases: [0, 1].flatMap((parallelIndex) => [1, 2].map((iteration) => {
    const title = `phase-failure track ${parallelIndex + 1} iteration ${iteration}`;
    const name = `acceptance-failure-s${parallelIndex}-i${iteration}`;
    return { testId: `failure-${parallelIndex}-${iteration}`, title, project: '', retry: 0, parallelIndex,
      profileId: `profile-${parallelIndex}`, profileName: `name-${parallelIndex}`, expectedStatus: 'passed',
      status: parallelIndex === 0 && iteration === 2 ? 'failed' : 'passed',
      attachment: { name, path: `/isolated/${name}`, contentType: 'text/plain' } };
  })),
};

function persisted(team = false) {
  const planned = structuredClone(expected);
  const actual = { id: runId, status: planned.status, workers: 2, totals: { passed: 3, failed: 1, flaky: 0, skipped: 0 }, signals: [] };
  if (team) {
    planned.runId = runId;
    actual.profileUsages = [];
  }
  const contents = new Map();
  for (const [seq, row] of planned.cases.entries()) {
    if (team) row.project = 'j1-acceptance';
    const { attachment, title, profileId, ...fields } = row;
    const { name, path, contentType } = attachment;
    let stored = { ...attachment };
    if (team) {
      row.profileUsageId = `c469273b-7fc2-4c5e-be98-c7ea30acceb${row.parallelIndex}`;
      fields.profileUsageId = row.profileUsageId;
      if (!actual.profileUsages.some((usage) => usage.id === row.profileUsageId)) {
        actual.profileUsages.push({ id: row.profileUsageId, profileId, parallelIndex: row.parallelIndex, project: row.project,
          stateRevision: null });
      }
      stored = { attachmentId: `9ad11bdb-ec42-4323-8277-784f192832b${seq}`, name, mediaType: contentType,
        signalSeq: seq, syncState: 'ready' };
    }
    contents.set(stored.attachmentId ?? path, `agilelynx-acceptance:${name}\n`);
    actual.signals.push({ ...fields, titlePath: ['', '', 'acceptance.spec.ts', title], seq, attachments: [stored] });
  }
  const readAttachment = (attachment) => contents.get(attachment.attachmentId ?? attachment.path);
  return { planned, actual, contents, readAttachment };
}

test('rejects the exact prior blind spot: all slot zero, all passed, same attachment', async () => {
  const { planned, actual, readAttachment } = persisted();
  const common = actual.signals[0].attachments[0];
  for (const signal of actual.signals) Object.assign(signal, { parallelIndex: 0, profileName: 'name-0',
    status: 'passed', attachments: [common] });
  await assert.rejects(verifyReport(planned, actual, readAttachment), /persisted signal status/);
});

for (const team of [false, true]) {
  const mode = team ? 'team' : 'personal';
  test(`${mode}: exact case matching permits persisted delivery order to differ`, async () => {
    const { planned, actual, readAttachment } = persisted(team);
    actual.signals.reverse();
    await verifyReport(planned, actual, readAttachment);
  });
  const mutations = {
    'missing row': (run) => run.signals.pop(),
    'duplicate test ID': (run) => { run.signals[3].testId = run.signals[0].testId; },
    'duplicate sequence': (run) => { run.signals[2].seq = run.signals[0].seq; },
    'cross-phase test ID': (run) => { run.signals[2].testId = 'first-1-1'; },
    'incorrect project': (run) => { run.signals[2].project = 'unexpected-project'; },
    'incorrect status': (run) => { run.signals[1].status = 'passed'; },
    'incorrect expected status': (run) => { run.signals[1].expectedStatus = 'failed'; },
    'incorrect slot': (run) => { run.signals[1].parallelIndex = 1; },
    'incorrect profile': (run) => { run.signals[2].profileName = 'name-0'; },
    'incorrect run status': (run) => { run.status = 'passed'; },
    'incorrect title': (run) => { run.signals[0].titlePath[3] = 'phase-first track 1 iteration 1'; },
    'reused attachment identity': (run) => {
      const key = team ? 'attachmentId' : 'path';
      run.signals[1].attachments[0][key] = run.signals[0].attachments[0][key];
    },
    'missing attachment': (run) => { run.signals[1].attachments = []; },
    'incorrect attachment bytes': (run, contents) => {
      const attachment = run.signals[1].attachments[0];
      contents.set(attachment.attachmentId ?? attachment.path, 'wrong individual test content');
    },
    ...(team ? {
      'wrong attachment-to-signal binding': (run) => { run.signals[0].attachments[0].signalSeq = 3; },
      'inconsistent usage for one signal': (run) => { run.signals[0].profileUsageId = run.profileUsages[1].id; },
      'self-consistent but fabricated start usage': (run) => {
        const replacement = '13ced77a-75a1-48fc-8f2c-59a3406ad025';
        run.profileUsages[0].id = replacement;
        for (const signal of run.signals.filter((signal) => signal.parallelIndex === 0)) signal.profileUsageId = replacement;
      },
      'wrong report writer run': (run) => { run.id = '13ced77a-75a1-48fc-8f2c-59a3406ad025'; },
    } : {}),
  };
  for (const [description, mutate] of Object.entries(mutations)) test(`${mode}: rejects ${description}`, async () => {
    const { planned, actual, contents, readAttachment } = persisted(team);
    mutate(actual, contents);
    await assert.rejects(verifyReport(planned, actual, readAttachment));
  });
}

test('rejects same-version browser at wrong executable and rejects a non-overlapping sample', () => {
  const peers = [{ slot: 0, pid: 41 }, { slot: 1, pid: 42 }];
  const sample = { processes: [{ pid: 41, executable: '/owned/A' }, { pid: 42, executable: '/owned/A' }] };
  verifyLiveProcesses(peers, sample, '/owned/A');
  assert.throws(() => verifyLiveProcesses(peers, { processes: [sample.processes[0]] }, '/owned/A'));
  assert.throws(() => verifyLiveProcesses(peers, { processes: [sample.processes[0], { pid: 42, executable: '/owned/B' }] }, '/owned/A'));
  assert.throws(() => verifyLiveProcesses([peers[0], { slot: 1, pid: 41 }], sample, '/owned/A'));
});

test('preview cross-checks the actual instance, revision and exact pending attachment ID', async () => {
  const { planned, actual, readAttachment } = persisted(true);
  for (const [slot, usage] of actual.profileUsages.entries()) {
    usage.instanceId = `instance-${slot}`;
    for (const row of planned.cases.filter((row) => row.parallelIndex === slot)) {
      row.instanceId = usage.instanceId;
      row.stateRevision = null;
    }
  }
  for (const signal of actual.signals) {
    signal.attachments[0].syncState = 'pending';
    planned.cases.find((row) => row.testId === signal.testId).attachment.attachmentId = signal.attachments[0].attachmentId;
  }
  const options = { attachmentState: 'pending' };
  await verifyReport(planned, actual, readAttachment, options);
  await assert.rejects(verifyReport(planned, actual, readAttachment), /attachment availability/);
  actual.profileUsages[0].instanceId = 'other-instance';
  await assert.rejects(verifyReport(planned, actual, readAttachment, options), /usage instance/);
  actual.profileUsages[0].instanceId = 'instance-0';
  actual.profileUsages[0].stateRevision = '1';
  await assert.rejects(verifyReport(planned, actual, readAttachment, options), /usage state revision/);
  actual.profileUsages[0].stateRevision = null;
  actual.signals[0].attachments[0].attachmentId = 'd0342402-339c-4bc1-ba99-a421a59185a6';
  await assert.rejects(verifyReport(planned, actual, readAttachment, options), /attachment declaration/);
});

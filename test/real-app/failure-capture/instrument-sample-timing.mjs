// Apply only to a separate diagnostic installation. The acceptance tarball is untouched.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

const dist = resolve(process.argv[2]);
assert.equal(basename(dist), 'dist');
const prelude = `import { appendFileSync as appendSampleTiming } from 'node:fs';
const sampleTiming = (event, details = {}) => {
  const destination = process.env.M3_SAMPLE_TIMING;
  if (!destination) return;
  try { appendSampleTiming(destination, JSON.stringify({ type: 'sample-timing', event,
    at: process.hrtime.bigint().toString(), pid: process.pid, ...details }) + '\\n', { mode: 0o600 }); }
  catch { /* observations cannot change capture results */ }
};
`;
const patches = {
  'live-capture.js': [
    ['    signal.throwIfAborted();\n    const metadata = await page.context().newCDPSession(page);',
      `    sampleTiming('page-sample-start');
    signal.addEventListener('abort', () => sampleTiming('page-sample-abort'), { once: true });
    signal.throwIfAborted();
    const metadata = await page.context().newCDPSession(page);
    sampleTiming('page-metadata-session');`],
    ["        target = await metadata.send('Target.getTargetInfo');",
      "        target = await metadata.send('Target.getTargetInfo');\n        sampleTiming('page-target-return');"],
    ['    const socket = await socketFor(endpoint, runtime, signal);',
      "    sampleTiming('page-socket-start');\n    const socket = await socketFor(endpoint, runtime, signal);\n    sampleTiming('page-socket-connected');"],
    ["        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });",
      "        const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });\n        sampleTiming('page-target-attached');"],
    ["        const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: first.id, worldName }, sessionId);",
      "        const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: first.id, worldName }, sessionId);\n        sampleTiming('page-world-return');"],
    ['            const sampleUntil = Math.min(cleanupDeadline, performance.now() + SAMPLE_MS);',
      `            const sampleUntil = Math.min(cleanupDeadline, performance.now() + SAMPLE_MS);
            sampleTiming('sample-budget', { worker: info.workerIndex, retry: info.retry, slot: info.parallelIndex,
              sampleBudgetMs: sampleUntil - performance.now(), cleanupBudgetMs: cleanupDeadline - performance.now() });`],
    ['            if (!await writer.verify(sampleUntil))',
      `            sampleTiming('initial-verify-start');
            const firstProof = await writer.verify(sampleUntil);
            sampleTiming('initial-verify-end', { verified: firstProof, remainingMs: sampleUntil - performance.now() });
            if (!firstProof)`],
    ['                const proof = lastProof.then(() => writer.verify(sampleUntil));',
      `                const proof = lastProof.then(async () => {
                  sampleTiming('page-verify-start', { remainingMs: sampleUntil - performance.now() });
                  const verified = await writer.verify(sampleUntil);
                  sampleTiming('page-verify-end', { verified, remainingMs: sampleUntil - performance.now() });
                  return verified;
                });`],
    ['            const sample = await capture({ status, expectedStatus: info.expectedStatus }, pages);',
      `            const sample = await capture({ status, expectedStatus: info.expectedStatus }, pages);
            sampleTiming('sample-complete', { kind: sample.kind, pageKinds: sample.kind === 'sampled' ? sample.pages.map(page => page.kind) : [],
              remainingMs: sampleUntil - performance.now() });`],
    ['            const ref = await writer.stage({ caseAttemptId: randomUUID(),',
      "            sampleTiming('stage-start');\n            const ref = await writer.stage({ caseAttemptId: randomUUID(),"],
    ['            if (ref && writer.active() && info.status === status && liveCaptureDeadline(info, runtime.now)) {',
      "            sampleTiming('stage-end', { receipt: !!ref });\n            if (ref && writer.active() && info.status === status && liveCaptureDeadline(info, runtime.now)) {"],
  ],
  'failure-capture.js': [
    ['        const reply = legacy\n',
      "        sampleTiming('confirm-start', { remainingMs: deadline - performance.now() });\n        const reply = legacy\n"],
    ['        if (reply?.status !== 200)\n',
      "        sampleTiming('confirm-reply', { status: reply?.status ?? null, remainingMs: deadline - performance.now() });\n        if (reply?.status !== 200)\n"],
    ['        const confirmed = captureUsage(start.failureCapture);',
      "        const confirmed = captureUsage(start.failureCapture);\n        sampleTiming('confirm-identity', { matching: confirmed?.usageId === usage.usageId && confirmed.expiresAt === usage.expiresAt });"],
  ],
  'index.js': [
    ['            await page.close().catch(() => { });',
      "            sampleTiming('page-fixture-close-start');\n            await page.close().catch(() => { });\n            sampleTiming('page-fixture-close-end');"],
    ['                await agilelynxSession.closeTestPages?.();',
      "                { sampleTiming('context-fixture-close-start'); await agilelynxSession.closeTestPages?.(); sampleTiming('context-fixture-close-end'); }"] ,
  ],
};
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const changes = [];
for (const [name, insertions] of Object.entries(patches)) {
  const path = join(dist, name);
  const original = await readFile(path, 'utf8');
  assert(!original.includes('const sampleTiming ='), 'must use a fresh independent copy');
  let text = original;
  for (const [anchor, replacement] of insertions) {
    const offset = text.indexOf(anchor);
    assert(offset >= 0 && text.indexOf(anchor, offset + anchor.length) === -1, 'expected exactly one timing anchor in ' + name);
    text = text.slice(0, offset) + replacement + text.slice(offset + anchor.length);
  }
  changes.push({ name, path, original, instrumented: prelude + text });
}
for (const { path, instrumented } of changes) await writeFile(path, instrumented);
console.log(JSON.stringify(changes.map(({ name, original, instrumented }) => ({
  name, original: sha256(original), instrumented: sha256(instrumented),
}))));

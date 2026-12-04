import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { CaptureRunState, type CaptureRef } from '../../src/failure-capture.js';
import { fileAttachmentProof, readFailureFiles, writeFailureFiles } from '../../src/file-source-record.js';

let root: string;
let state: CaptureRunState;
const ref: CaptureRef = { version: 1, runId: 'a0000000-0000-4000-8000-000000000000',
  captureId: 'b0000000-0000-4000-8000-000000000000', stageId: 'c0000000-0000-4000-8000-000000000000',
  attempt: { caseAttemptId: 'd0000000-0000-4000-8000-000000000000', project: 'fixture', testId: 'case',
    retry: 1, parallelIndex: 0, workerIndex: 1, status: 'failed', expectedStatus: 'passed' } };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agilelynx-source-proof-'));
  state = new CaptureRunState(join(root, 'capture-disabled'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('matches the original final attachment without storing or accepting a reporter path as proof', async () => {
  const attachment = { name: 'screenshot', contentType: 'image/png', path: join(root, 'private-fixture.png') };
  writeFileSync(attachment.path, 'generated');
  const proof = fileAttachmentProof(attachment.path, 'screenshot')!;
  await writeFailureFiles(state, ref, [proof], performance.now() + 1000);
  const serialized = readFileSync(state.fileSourceBridgePath(ref.stageId)!, 'utf8');
  expect(serialized).not.toContain(attachment.path);
  expect((await readFailureFiles(state, ref, [attachment], performance.now() + 1000))?.files[0]?.path).toBe(attachment.path);
  expect(await readFailureFiles(state, ref, [{ ...attachment, path: join(root, 'foreign.png') }], performance.now() + 1000))
    .toBeUndefined();
  expect(await readFailureFiles(state, ref, [attachment, { ...attachment, path: join(root, 'duplicate.png') }],
    performance.now() + 1000)).toBeUndefined();
  expect(await readFailureFiles(state, { ...ref, attempt: { ...ref.attempt, retry: 2 } }, [attachment],
    performance.now() + 1000)).toBeUndefined();
  expect(await readFailureFiles(state, ref, [attachment], performance.now())).toBeUndefined();
});

import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { rawTraceProof, readRawTraceProof } from '../../src/raw-trace-proof.js';

const run = '566ec684-041d-4706-b5c2-e351a48a02e7';
const key = 'a1'.repeat(32);
const attempt = { testId: 'ordinary', project: '', retry: 1, parallelIndex: 0, workerIndex: 2,
  status: 'failed', expectedStatus: 'passed' };
const pin = { file: 'file-fingerprint', parent: 'parent-fingerprint' };
const header = { wallTime: 100, monotonicTime: 200 };
const path = resolve('isolated-fixture', 'trace.zip');
const trace = { name: 'trace', contentType: 'application/zip', path };
const proof = rawTraceProof(key, run, attempt, path, pin, '1.64.1', header);

it('authenticates the worker finalizer proof in memory without exposing the key or path', () => {
  expect(proof.body?.includes(key)).toBe(false);
  expect(proof.body?.includes(path)).toBe(false);
  expect(readRawTraceProof(key, run, attempt, [trace, proof])).toEqual({ path, pin, producer: '1.64.1', testTrace: header });
});

it('rejects the same proof exchanged across run, attempt, path, producer, or reporter', () => {
  const otherRun = 'bd8b2900-7428-4955-aeb0-055449572884';
  const tampered = { ...proof, body: Buffer.from(proof.body!.toString().replace('1.64.1', '1.64.0')) };
  expect(readRawTraceProof(key, otherRun, attempt, [trace, proof])).toBeUndefined();
  expect(readRawTraceProof(key, run, { ...attempt, retry: 0 }, [trace, proof])).toBeUndefined();
  expect(readRawTraceProof(key, run, { ...attempt, workerIndex: 1 }, [trace, proof])).toBeUndefined();
  expect(readRawTraceProof(key, run, attempt, [{ ...trace, path: resolve('wrong-attempt', 'trace.zip') }, proof])).toBeUndefined();
  expect(readRawTraceProof(key, run, attempt, [trace, tampered])).toBeUndefined();
  expect(readRawTraceProof('91'.repeat(32), run, attempt, [trace, proof])).toBeUndefined();
});

it('leaves same-name custom or ambiguous attachments outside the extension', () => {
  expect(readRawTraceProof(key, run, attempt, [trace])).toBeUndefined();
  expect(readRawTraceProof(key, run, attempt, [trace, trace, proof])).toBeUndefined();
  expect(readRawTraceProof(key, run, attempt, [trace, proof, proof])).toBeUndefined();
});

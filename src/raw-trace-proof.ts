import { createHmac, timingSafeEqual } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { FailureFilePin, TestTraceHeader } from './file-source-artifact.js';
import type { RawTraceAttempt } from './raw-trace-client.js';
import { strictJson } from './strict-json.js';

export const RAW_TRACE_PROOF = '_agilelynx-raw-trace-proof';
type Attachment = { name: string; contentType: string; path?: string; body?: Buffer };
type NativeProof = { pin: FailureFilePin; testTrace: TestTraceHeader; producer: string };

function seal(key: string, runId: string, attempt: RawTraceAttempt, path: string, proof: NativeProof): Buffer {
  const { pin, testTrace, producer } = proof;
  const message = JSON.stringify([runId, attempt, path, pin.file, pin.parent, testTrace.wallTime, testTrace.monotonicTime, producer]);
  return createHmac('sha256', Buffer.from(key, 'hex')).update(message).digest();
}

/** A local result attachment published after the native ZIP is complete. Neither the key nor path is in its body. */
export function rawTraceProof(key: string, runId: string, attempt: RawTraceAttempt, path: string,
  pin: FailureFilePin, producer: string, testTrace: TestTraceHeader): Attachment {
  const proof = { pin, producer, testTrace };
  return { name: RAW_TRACE_PROOF, contentType: 'application/json',
    body: Buffer.from(JSON.stringify({ ...proof, seal: seal(key, runId, attempt, path, proof).toString('hex') })) };
}

/** Authenticate the finalizer's small result proof in memory. Read the Trace only after the signal. */
export function readRawTraceProof(key: string, runId: string, attempt: RawTraceAttempt, attachments: readonly Attachment[]):
  (NativeProof & { path: string }) | undefined {
  const traces = attachments.filter(attachment => attachment.name === 'trace');
  const trace = traces[0];
  const proofs = attachments.filter(attachment => attachment.name === RAW_TRACE_PROOF);
  const marker = proofs[0];
  if (traces.length !== 1 || !trace?.path || !isAbsolute(trace.path) || trace.contentType !== 'application/zip' ||
      trace.body !== undefined || proofs.length !== 1 || !marker?.body?.length || marker.body.length > 4096 ||
      marker.path !== undefined || marker.contentType !== 'application/json') return undefined;
  const path = trace.path;
  try {
    const proof = strictJson(new TextDecoder('utf-8', { fatal: true }).decode(marker.body)) as NativeProof & { seal: string };
    if (typeof proof?.producer !== 'string' || typeof proof.pin?.file !== 'string' || typeof proof.pin?.parent !== 'string' ||
        !Number.isFinite(proof.testTrace?.wallTime) || !Number.isFinite(proof.testTrace?.monotonicTime) ||
        typeof proof.seal !== 'string' || !/^[0-9a-f]{64}$/.test(proof.seal)) return undefined;
    if (!timingSafeEqual(Buffer.from(proof.seal, 'hex'), seal(key, runId, attempt, path, proof))) return undefined;
    const { producer, pin, testTrace } = proof;
    return { producer, pin, testTrace, path };
  } catch { return undefined; }
}

import { createHash } from 'node:crypto';
import { constants, renameSync } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { CaptureRef, CaptureRunState } from './failure-capture.js';
import { pinFailureFile, type FailureFilePin, type FileSourceKind, type TestTraceHeader } from './file-source-artifact.js';
import { strictJson } from './strict-json.js';

interface FileAttachmentProof {
  kind: FileSourceKind;
  pathDigest: string;
  pin: FailureFilePin;
  producer?: string;
  testTrace?: TestTraceHeader;
  originalTrace?: FailureFilePin;
  expectedSha256?: string;
}
interface Attachment { name: string; contentType: string; path?: string; body?: Buffer }
type SourceRecord = { owner: string; expires: string; proofs: FileAttachmentProof[] };
const LIMIT = 8192;
const mediaTypes = { trace: 'application/zip', screenshot: 'image/png' } as const;
const pathDigest = (path: string): string => createHash('sha256').update(path).digest('hex');
const owner = (ref: CaptureRef): string => createHash('sha256').update(JSON.stringify(ref)).digest('hex');

export function fileAttachmentProof(path: string, kind: FileSourceKind, producer?: string,
  source?: Pick<FileAttachmentProof, 'testTrace' | 'originalTrace' | 'expectedSha256'>): FileAttachmentProof | undefined {
  const pin = pinFailureFile(path);
  if (!pin || (kind === 'trace' && !producer)) return undefined;
  return { kind, pin, pathDigest: pathDigest(path), ...(producer ? { producer } : {}), ...source };
}

export async function writeFailureFiles(state: CaptureRunState, ref: CaptureRef, proofs: FileAttachmentProof[],
  deadline: number, publishBy = deadline, signal?: AbortSignal): Promise<void> {
  const path = state.fileSourceBridgePath(ref.stageId);
  const remaining = deadline - performance.now();
  if (!path || proofs.length === 0 || !Number.isFinite(remaining) || remaining <= 0) return;
  const expires = (process.hrtime.bigint() + BigInt(Math.floor(remaining * 1e6))).toString();
  const content = JSON.stringify({ owner: owner(ref), expires, proofs });
  if (Buffer.byteLength(content) > LIMIT) return;
  const pending = `${path}.tmp`;
  await writeFile(pending, content, { mode: 0o600, flag: 'wx', signal });
  if (!signal?.aborted && state.active() && performance.now() < publishBy) renameSync(pending, path);
}

export async function readFailureFiles(state: CaptureRunState, ref: CaptureRef, attachments: readonly Attachment[],
  endDeadline: number): Promise<{ deadline: number; files: (FileAttachmentProof & { path: string })[] } | undefined> {
  const path = state.fileSourceBridgePath(ref.stageId);
  if (!path || performance.now() >= endDeadline) return undefined;
  try {
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let value: SourceRecord;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size <= 0 || stat.size > LIMIT) return undefined;
      const bytes = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== stat.size) return undefined;
      value = strictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead))) as SourceRecord;
    } finally {
      await file.close();
    }
    if (value?.owner !== owner(ref) || !/^\d{1,24}$/.test(value.expires) || !Array.isArray(value.proofs) ||
        value.proofs.length > 2 || new Set(value.proofs.map((proof) => proof?.kind)).size !== value.proofs.length) return undefined;
    const remaining = Number(BigInt(value.expires) - process.hrtime.bigint()) / 1e6;
    const deadline = Math.min(endDeadline, performance.now() + remaining);
    if (!state.active() || performance.now() >= deadline) return undefined;
    const files = value.proofs.flatMap((proof) => {
      if (!proof || (proof.kind !== 'trace' && proof.kind !== 'screenshot') ||
          !/^[0-9a-f]{64}$/.test(proof.pathDigest) || typeof proof.pin?.file !== 'string' || typeof proof.pin.parent !== 'string')
        return [];
      if (proof.testTrace !== undefined && (proof.kind !== 'trace' ||
          !Number.isFinite(proof.testTrace?.wallTime) || !Number.isFinite(proof.testTrace?.monotonicTime))) return [];
      const candidates = attachments.filter((attachment) => attachment.name === proof.kind);
      const candidate = candidates[0];
      if (candidates.length !== 1 || candidate?.body !== undefined || !candidate.path || !isAbsolute(candidate.path) ||
          candidate.contentType !== mediaTypes[proof.kind] || pathDigest(candidate.path) !== proof.pathDigest) return [];
      return [{ ...proof, path: candidate.path }];
    });
    return files.length ? { deadline, files } : undefined;
  } catch { return undefined; }
}

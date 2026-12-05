import type { TestInfo } from '@playwright/test';
import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { CaptureRef, CaptureRunState } from './failure-capture.js';
import { fileSourcePeer, pinFailureFile, type FileSourceKind, type TestTraceHeader } from './file-source-artifact.js';
import { fileAttachmentProof, writeFailureFiles } from './file-source-record.js';
import { rawTraceAttempt } from './raw-trace-client.js';
import { rawTraceProof } from './raw-trace-proof.js';

type Attachment = TestInfo['attachments'][number];
type Proof = NonNullable<ReturnType<typeof fileAttachmentProof>>;
type Candidate = { attachment: Attachment; proof: Proof };
type Tracing = {
  stopIfNeeded(): Promise<void>;
  _shouldAbandonTrace?: () => boolean;
  _contextCreatedEvent?: TestTraceHeader;
};
type Watch = { peer: NonNullable<ReturnType<typeof fileSourcePeer>>; candidates: Candidate[]; capture: boolean;
  stage?: { ref: CaptureRef; deadline: number } };
const watches = new WeakMap<TestInfo, Watch>();
type CaptureSource = { state: CaptureRunState; deadline: (clock: () => number) => number | undefined };
type RawTraceBinding = (signal: AbortSignal) => Promise<{ key: string; runId: string } | undefined>;

function remember(info: TestInfo, watch: Watch, attachment: Attachment, kind: FileSourceKind,
  source: Pick<Proof, 'testTrace' | 'originalTrace' | 'expectedSha256'>): void {
  const path = attachment.path;
  if (!path || attachment.body !== undefined || !isAbsolute(path)) return;
  const suffix = relative(info.outputDir, path);
  if (!suffix || isAbsolute(suffix) || suffix === '..' || suffix.startsWith(`..${sep}`)) return;
  const contentType = kind === 'trace' ? 'application/zip' : 'image/png';
  if (attachment.name !== kind || attachment.contentType !== contentType) return;
  const proof = fileAttachmentProof(path, kind, kind === 'trace' ? watch.peer.version : undefined, source);
  if (proof) watch.candidates.push({ attachment, proof });
}

/** Observe only the audited Playwright result producers, before the final result is sent. */
export function watchNativeFailureFiles(info: TestInfo, capture?: CaptureSource, rawTrace?: RawTraceBinding): void {
  const peer = fileSourcePeer();
  const tracing = (info as { _tracing?: Tracing })._tracing;
  if (!peer || typeof tracing?.stopIfNeeded !== 'function' || watches.has(info) || (!capture?.state.active() && !rawTrace)) return;
  const watch: Watch = { peer, candidates: [], capture: !!capture };
  const attachments = info.attachments;
  const originalStop = tracing.stopIfNeeded;
  const abandon = tracing._shouldAbandonTrace;
  const marker = tracing._contextCreatedEvent;
  const header = marker && Number.isFinite(marker.wallTime) && Number.isFinite(marker.monotonicTime) ?
    { wallTime: marker.wallTime, monotonicTime: marker.monotonicTime } : undefined;
  tracing.stopIfNeeded = async function () {
    const { stage } = watch;
    const rawAttempt = rawTrace && info.status && rawTraceAttempt({ testId: info.testId, project: info.project.name, retry: info.retry,
      parallelIndex: info.parallelIndex, workerIndex: info.workerIndex, status: info.status, expectedStatus: info.expectedStatus });
    const path = join(info.outputDir, 'trace.zip');
    const before = attachments.length;
    let replaced: string | undefined;
    let native = false;
    if ((stage || rawAttempt) && header && abandon) try {
      native = !abandon.call(this);
      if (native) replaced = pinFailureFile(path)?.file;
    } catch { /* original Playwright tracing remains unaffected */ }
    try {
      await originalStop.call(this);
      const captureMatches = stage && capture && info.status === stage.ref.attempt.status;
      let registeredNative: ReturnType<typeof pinFailureFile>;
      // The captured native finalizer allocated this attempt's standard output,
      // while the header pins the actual TestTracing instance to its result.
      if (native && header) {
        const added = attachments.slice(before).filter((attachment) => attachment.path === path);
        const current = pinFailureFile(path);
        if (current && current.file !== replaced && added.length === 1) {
          const attachment = added[0]!;
          if (captureMatches) remember(info, watch, attachment, 'trace', { testTrace: header });
          if (rawAttempt && attachments.filter(item => item.name === 'trace').length === 1 &&
              attachment.name === 'trace' && attachment.contentType === 'application/zip' && attachment.body === undefined)
            registeredNative = current;
        }
      }
      if (captureMatches) {
        const proofs = watch.candidates.filter(({ attachment, proof }) => attachments.includes(attachment) &&
          attachments.filter(({ name }) => name === proof.kind).length === 1).map(({ proof }) => proof);
        const currentDeadline = capture.deadline(peer.now);
        const workMs = currentDeadline === undefined ? 0 :
          Math.min(40, Math.floor(Math.min(stage.deadline, currentDeadline) - performance.now()));
        if (proofs.length && workMs > 0) {
          const signal = AbortSignal.timeout(workMs);
          await Promise.race([writeFailureFiles(capture.state, stage.ref, proofs, stage.deadline, performance.now() + workMs, signal),
            delay(workMs, undefined, { signal })]).catch(() => {});
        }
      }
      if (rawTrace && rawAttempt && rawAttempt.status === info.status && registeredNative && header) {
        const pin = registeredNative;
        const signal = AbortSignal.timeout(40);
        const persist = async () => {
          const binding = await rawTrace(signal);
          if (binding && !signal.aborted)
            attachments.push(rawTraceProof(binding.key, binding.runId, rawAttempt, path, pin, peer.version, header));
        };
        await Promise.race([persist(), delay(40, undefined, { signal })]).catch(() => {});
      }
    } finally {
      tracing.stopIfNeeded = originalStop;
      watches.delete(info);
    }
  };
  watches.set(info, watch);
}

/** Track the native Playwright API output that the package itself just completed and attached. */
export async function attachNativeFailureFile(info: TestInfo, kind: FileSourceKind, path: string, contentType: string,
  nativeBytes?: Buffer): Promise<void> {
  const watch = watches.get(info);
  const original = watch?.capture ? pinFailureFile(path) : undefined;
  const before = info.attachments.length;
  await info.attach(kind, { path, contentType });
  if (!watch || !original) return;
  try {
    const current = pinFailureFile(path);
    if (current?.file !== original.file || current.parent !== original.parent) return;
    // This finalized attachment is the copy created by the audited peer's testInfo.attach.
    const suffix = kind === 'trace' ? '.zip' : '.png';
    const output = join(info.outputDir, 'attachments', `${kind}-${createHash('sha1').update(path).digest('hex')}${suffix}`);
    const candidates = info.attachments.slice(before).filter((attachment) => attachment.path === output);
    if (candidates.length !== 1) return;
    if (kind === 'screenshot' && nativeBytes?.length) remember(info, watch, candidates[0]!, kind,
      { expectedSha256: createHash('sha256').update(nativeBytes).digest('hex') });
    else if (kind === 'trace') remember(info, watch, candidates[0]!, kind, { originalTrace: original });
  } catch { /* only the optional proof is lost */ }
}

export function associateFileSourceStage(info: TestInfo, ref: CaptureRef, deadline: number): void {
  const watch = watches.get(info);
  if (watch) watch.stage = { ref, deadline };
}

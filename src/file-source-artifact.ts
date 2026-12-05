import { createHash } from 'node:crypto';
import { constants, lstatSync, readFileSync, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute } from 'node:path';
import type { Readable } from 'node:stream';
import { MAX_FILE_SOURCE_BYTES, type FileSourceDigest } from './failure-capture.js';
import { strictJson } from './strict-json.js';

export type FileSourceKind = FileSourceDigest['kind'];
export interface FailureFilePin { file: string; parent: string }
const MAX_TRACE_HEADER = 65_536;
const PNG_SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

type ZipEntry = { fileName: string };
type TraceZip = {
  eachEntry(): AsyncIterable<ZipEntry>;
  openReadStreamPromise(entry: ZipEntry): Promise<Readable>;
  close(): void;
};
type ZipReader = { fromBufferPromise(bytes: Buffer, options: { autoClose: boolean }): Promise<TraceZip> };

// These versions expose the traced TestInfo lifecycle and the v10 trace stream
// header. A future peer can still run all fixtures, with no file registration.
export interface FileSourcePeer { version: string; zip: ZipReader; now: () => number }
export interface TestTraceHeader { wallTime: number; monotonicTime: number }
let peer: FileSourcePeer | null | undefined;
export function fileSourcePeer(): FileSourcePeer | undefined {
  if (peer !== undefined) return peer ?? undefined;
  peer = null;
  try {
    const local = createRequire(import.meta.url);
    const runner = createRequire(local.resolve('@playwright/test/package.json'));
    const packageFile = runner.resolve('playwright/package.json');
    const native = createRequire(packageFile);
    const version = JSON.parse(readFileSync(packageFile, 'utf8')).version;
    const core = native('playwright-core/package.json');
    if ((version !== '1.64.0' && version !== '1.64.1') || core.version !== version) return undefined;
    const { yauzl } = native('playwright-core/lib/utilsBundle');
    const now = native('playwright-core/lib/coreBundle').iso?.monotonicTime;
    if (typeof yauzl?.fromBufferPromise !== 'function' || typeof now !== 'function') return undefined;
    peer = { version, zip: yauzl, now };
  } catch { /* no verified peer */ }
  return peer ?? undefined;
}

const identity = (stat: BigIntStats): string => `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
function fileStamp(stat: BigIntStats): string | undefined {
  if (!stat.isFile() || stat.ino === 0n || stat.nlink !== 1n || stat.size <= 0n || stat.size > BigInt(MAX_FILE_SOURCE_BYTES)) return undefined;
  return `${identity(stat)}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

export function pinFailureFile(path: string): FailureFilePin | undefined {
  if (!isAbsolute(path)) return undefined;
  try {
    const parent = lstatSync(dirname(path), { bigint: true });
    const file = fileStamp(lstatSync(path, { bigint: true }));
    return file && parent.isDirectory() ? { file, parent: identity(parent) } : undefined;
  } catch { return undefined; }
}

async function matchesPath(path: string, pin: FailureFilePin): Promise<boolean> {
  const parent = await lstat(dirname(path), { bigint: true });
  return parent.isDirectory() && identity(parent) === pin.parent &&
    fileStamp(await lstat(path, { bigint: true })) === pin.file;
}

async function firstTraceLine(stream: Readable, signal: AbortSignal): Promise<string> {
  const stop = () => stream.destroy(new Error('Trace header deadline'));
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      signal.throwIfAborted();
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const end = data.indexOf(10);
      const part = end < 0 ? data : data.subarray(0, end);
      size += part.length;
      if (size > MAX_TRACE_HEADER) throw new Error('Trace header too large');
      chunks.push(part);
      if (end >= 0) break;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size));
  } finally {
    signal.removeEventListener('abort', stop);
    stream.destroy();
  }
}

async function agreesWithTraceProducer(bytes: Buffer, producer: string, signal: AbortSignal,
  testTrace?: TestTraceHeader): Promise<boolean> {
  const runtime = fileSourcePeer();
  if (runtime?.version !== producer) return false;
  const archive = await runtime.zip.fromBufferPromise(bytes, { autoClose: false });
  try {
    const seen = new Set<string>();
    for await (const entry of archive.eachEntry()) {
      signal.throwIfAborted();
      if (!entry.fileName.endsWith('.trace')) continue;
      if (seen.has(entry.fileName)) return false;
      seen.add(entry.fileName);
      const header = strictJson(await firstTraceLine(await archive.openReadStreamPromise(entry), signal)) as
        { type?: unknown; version?: unknown; playwrightVersion?: unknown; origin?: unknown } & Partial<TestTraceHeader> | null;
      if (!header || header.type !== 'context-options' || header.version !== 10 || header.playwrightVersion !== producer) return false;
      if (testTrace && entry.fileName === 'test.trace' && (header.origin !== 'testRunner' ||
          header.wallTime !== testTrace.wallTime || header.monotonicTime !== testTrace.monotonicTime)) return false;
    }
    return seen.size > 0 && (!testTrace || seen.has('test.trace'));
  } finally {
    archive.close();
  }
}

export async function digestFailureFile(path: string, pin: FailureFilePin, kind: FileSourceKind, deadline: number,
  producer?: string, testTrace?: TestTraceHeader, cancel?: AbortSignal): Promise<FileSourceDigest | undefined> {
  const remaining = Math.floor(deadline - performance.now());
  if (!Number.isFinite(remaining) || remaining <= 0 || !isAbsolute(path) || cancel?.aborted) return undefined;
  if (kind === 'trace' && (!producer || producer !== fileSourcePeer()?.version)) return undefined;
  const timer = AbortSignal.timeout(remaining);
  const signal = cancel ? AbortSignal.any([timer, cancel]) : timer;
  try {
    if (!await matchesPath(path, pin) || signal.aborted) return undefined;
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    let traceBytes: Buffer | undefined;
    try {
      const stat = await file.stat({ bigint: true });
      if (fileStamp(stat) !== pin.file || !await matchesPath(path, pin) || signal.aborted) return undefined;
      const bytes = Number(stat.size);
      const hash = createHash('sha256');
      const block = kind === 'trace' ? traceBytes = Buffer.allocUnsafe(bytes) : Buffer.allocUnsafe(Math.min(bytes, 256 * 1024));
      let offset = 0;
      while (offset < bytes) {
        signal.throwIfAborted();
        const start = kind === 'trace' ? offset : 0;
        const count = Math.min(256 * 1024, bytes - offset);
        const { bytesRead } = await file.read(block, start, count, offset);
        if (bytesRead === 0) return undefined;
        if (offset === 0 && kind === 'screenshot' && !block.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return undefined;
        hash.update(block.subarray(start, start + bytesRead));
        offset += bytesRead;
      }
      if (kind === 'trace' && !await agreesWithTraceProducer(traceBytes!, producer!, signal, testTrace)) return undefined;
      if (signal.aborted || fileStamp(await file.stat({ bigint: true })) !== pin.file ||
          !await matchesPath(path, pin) || performance.now() >= deadline) return undefined;
      const sha256 = hash.digest('hex');
      return kind === 'trace' ? { kind, bytes, sha256, playwrightVersion: producer! } : { kind, bytes, sha256 };
    } finally {
      traceBytes?.fill(0);
      await file.close();
    }
  } catch { return undefined; }
}

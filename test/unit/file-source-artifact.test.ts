import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, renameSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pinFailureFile, digestFailureFile } from '../../src/file-source-artifact.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('fixture bytes')]);
const deadline = () => performance.now() + 1200;
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'agilelynx-file-source-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('digests only the originally pinned screenshot and checks its whole length', async () => {
  const path = join(root, 'failure.png');
  writeFileSync(path, PNG);
  const pinned = pinFailureFile(path)!;
  expect(await digestFailureFile(path, pinned, 'screenshot', deadline())).toEqual({
    kind: 'screenshot', bytes: PNG.length, sha256: createHash('sha256').update(PNG).digest('hex'),
  });
  expect(await digestFailureFile(path, pinned, 'screenshot', performance.now())).toBeUndefined();
  renameSync(path, join(root, 'older.png'));
  writeFileSync(path, PNG);
  expect(await digestFailureFile(path, pinned, 'screenshot', deadline())).toBeUndefined();
  expect(await digestFailureFile(path, pinFailureFile(path)!, 'screenshot', deadline())).toBeDefined();
  const link = join(root, 'linked.png');
  symlinkSync(path, link);
  expect(pinFailureFile(link)).toBeUndefined();
});

it('rejects a file written again in place after attachment', async () => {
  const path = join(root, 'failure.png');
  writeFileSync(path, PNG);
  const pinned = pinFailureFile(path)!;
  writeFileSync(path, Buffer.concat([PNG, Buffer.from('changed')]));
  expect(await digestFailureFile(path, pinned, 'screenshot', deadline())).toBeUndefined();
});

it('rejects an in-place change made during an otherwise complete read', async () => {
  const path = join(root, 'failure.png');
  writeFileSync(path, PNG);
  const pinned = pinFailureFile(path)!;
  const io = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(open).mockImplementationOnce(async (...args) => {
    const file = await io.open(...args);
    const actualRead = file.read.bind(file);
    file.read = (async (...readArgs: Parameters<typeof actualRead>) => {
      const result = await actualRead(...readArgs);
      const changed = Buffer.from(PNG);
      changed[changed.length - 1] ^= 1;
      writeFileSync(path, changed);
      const moved = new Date(Date.now() + 5000);
      utimesSync(path, moved, moved);
      return result;
    }) as typeof file.read;
    return file;
  });
  expect(await digestFailureFile(path, pinned, 'screenshot', deadline())).toBeUndefined();
});

const peer = createRequire(import.meta.url);
const traceHeader = (version: string) => JSON.stringify({ type: 'context-options', version: 10, playwrightVersion: version });
async function trace(entries: Record<string, string>, path: string): Promise<Buffer> {
  const { yazl } = peer('playwright-core/lib/utilsBundle');
  const archive = new yazl.ZipFile();
  for (const [name, content] of Object.entries(entries)) archive.addBuffer(Buffer.from(content), name);
  archive.end();
  const bytes = await buffer(archive.outputStream);
  writeFileSync(path, bytes);
  return bytes;
}

it('proves the producer from every trace stream in the pinned native ZIP', async () => {
  const path = join(root, 'trace.zip');
  const version = peer('playwright-core/package.json').version;
  const archive = await trace({ 'test.trace': traceHeader(version), '0-trace.trace': traceHeader(version) + '\n{}' }, path);
  expect(await digestFailureFile(path, pinFailureFile(path)!, 'trace', deadline(), version)).toEqual({
    kind: 'trace', bytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex'), playwrightVersion: version,
  });
  await trace({ 'test.trace': traceHeader(version), '0-trace.trace': traceHeader('1.63.0') }, path);
  expect(await digestFailureFile(path, pinFailureFile(path)!, 'trace', deadline(), version)).toBeUndefined();
  await trace({ 'test.trace': '{"type":"context-options","version":10,"playwrightVersion":"1.64.0","playwrightVersion":"1.64.1"}' }, path);
  expect(await digestFailureFile(path, pinFailureFile(path)!, 'trace', deadline(), version)).toBeUndefined();
});

it('rejects a valid trace from another attempt with a different native runner header', async () => {
  const path = join(root, 'trace.zip');
  const version = peer('playwright-core/package.json').version;
  const header = { wallTime: 100, monotonicTime: 30 };
  await trace({ 'test.trace': JSON.stringify({ type: 'context-options', version: 10, playwrightVersion: version,
    origin: 'testRunner', ...header }) }, path);
  const pin = pinFailureFile(path)!;
  expect(await digestFailureFile(path, pin, 'trace', deadline(), version, header)).toBeDefined();
  expect(await digestFailureFile(path, pin, 'trace', deadline(), version, { ...header, monotonicTime: 31 })).toBeUndefined();
});

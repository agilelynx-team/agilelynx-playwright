import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { redactPlaywrightReport, sha256, verifyKernelSnapshots, writeEvidence } from './d3-evidence.mjs';

const exec = promisify(execFile);
const inventory = fileURLToPath(new URL('./kernel-bundle-d3.py', import.meta.url));

test('keeping the stub byte-identical does not cover framework changes or escaping links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'd3-content-test-'));
  try {
    const contents = join(root, 'Fixture.app', 'Contents');
    const executable = join(contents, 'MacOS', 'Stub');
    const versions = join(contents, 'Frameworks', 'Core.framework', 'Versions');
    const framework = join(versions, 'A', 'Core');
    await mkdir(join(versions, 'A'), { recursive: true });
    await mkdir(join(contents, 'MacOS'));
    await writeFile(executable, 'same stub');
    await writeFile(framework, 'old');
    await symlink('A', join(versions, 'Current'));
    const read = async () => JSON.parse((await exec('python3', ['-B', inventory, executable])).stdout);
    const before = await read();
    assert.deepEqual(await read(), before);
    assert.deepEqual(before.entries.find(item => item.type === 'link'), {
      path: 'Contents/Frameworks/Core.framework/Versions/Current', type: 'link', target: 'A',
    });
    await writeFile(framework, 'new');
    const after = await read();
    assert.deepEqual(after.entries.find(item => item.path === after.executable),
      before.entries.find(item => item.path === before.executable));
    assert.notDeepEqual(after, before);
    await symlink('../outside', join(root, 'Fixture.app', 'escape'));
    await writeFile(join(root, 'outside'), 'external');
    await assert.rejects(read(), /bundle link escapes the root/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('App identity and content inventory must each match across the run', () => {
  const snapshot = { identity: { artifact_digest: 'original' }, file: { sha256: 'manifest' } };
  assert.doesNotThrow(() => verifyKernelSnapshots(snapshot, structuredClone(snapshot)));
  assert.throws(() => verifyKernelSnapshots(snapshot, { ...snapshot, identity: { artifact_digest: 'changed' } }), /App exact/);
  assert.throws(() => verifyKernelSnapshots(snapshot, { ...snapshot, file: { sha256: 'changed' } }), /inventory changed/);
});

test('native Playwright JSON keeps attempt fields and original ZIP references, dropping sensitive fields', async () => {
  const sensitive = 'synthetic-sensitive-field';
  const source = 'ordinary-case.spec.mjs';
  const id = `${'a'.repeat(20)}-${'b'.repeat(20)}`;
  const original = {
    config: { version: '1.64.1', workers: 1, rootDir: sensitive, argv: [sensitive] },
    errors: [{ message: sensitive }], stats: { expected: 0, unexpected: 1, skipped: 0, flaky: 0, duration: 12 },
    suites: [{ title: source, file: source, specs: [{ title: 'ordinary assertion failure', file: source, id,
      tests: [{ projectName: 'd3-native', expectedStatus: 'passed', results: [{ status: 'failed', workerIndex: 4,
        parallelIndex: 0, retry: 0, duration: 12, stdout: [{ text: sensitive }], stderr: [{ text: sensitive }],
        annotations: [{ description: sensitive }], errors: [{ stack: sensitive }],
        attachments: [{ name: 'trace', contentType: 'application/zip', path: sensitive, body: sensitive },
          { name: sensitive, body: sensitive }] }] }] }] }],
  };
  const clean = redactPlaywrightReport(original);
  assert.equal(clean.suites[0].specs[0].id, id);
  assert.deepEqual(clean.suites[0].specs[0].tests[0].results[0], { status: 'failed', workerIndex: 4, parallelIndex: 0,
    retry: 0, duration: 12, attachments: [{ name: 'trace', contentType: 'application/zip', path: 'failed.zip' }] });
  assert(!JSON.stringify(clean).includes(sensitive));
  const root = await mkdtemp(join(tmpdir(), 'd3-report-test-'));
  try {
    const record = await writeEvidence(root, 'playwright.json', clean);
    const saved = await readFile(join(root, record.file));
    assert.deepEqual(JSON.parse(saved), clean);
    assert.equal(record.bytes, saved.length);
    assert.equal(record.sha256, sha256(saved));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

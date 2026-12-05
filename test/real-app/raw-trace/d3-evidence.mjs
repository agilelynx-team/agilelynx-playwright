import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

export const project = 'd3-native';
export const chromium = '152.0.7977.140';
export const attempts = new Map([
  ['ordinary assertion failure', 'failed'], ['ordinary runner timeout', 'timedOut'], ['ordinary passed comparison', 'passed'],
]);
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const exec = promisify(execFile);

export async function writeEvidence(directory, file, value) {
  const data = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  await writeFile(join(directory, file), data, { flag: 'wx', mode: 0o600 });
  return { file, bytes: data.length, sha256: sha256(data) };
}

export async function snapshotKernel({ kernel, identityTool, env, scratch, output, phase }) {
  const { stdout: app } = await exec(identityTool, [kernel, join(scratch, `kernel-${phase}`)], { env, timeout: 60_000 });
  const { artifact_digest: digest, arch, ...build } = JSON.parse(app);
  assert(['aarch64', 'x86_64'].includes(arch), 'unexpected App architecture');
  assert.deepEqual(build, { major: 152, build: 0, chromium_version: chromium, os: 'macos',
    edition: 'agilelynx', source: 'dev' });
  assert.match(digest, /^[a-f0-9]{64}$/);
  const script = fileURLToPath(new URL('./kernel-bundle-d3.py', import.meta.url));
  const { stdout } = await exec('python3', ['-B', script, kernel], { env, timeout: 60_000, maxBuffer: 16 * 1024 ** 2 });
  const manifest = JSON.parse(stdout);
  const entry = manifest.entries.find(item => item.path === manifest.executable && item.type === 'file');
  assert(entry);
  const evidence = { identity: { ...build, arch, artifact_digest: digest }, ...manifest };
  const file = await writeEvidence(output, `kernel-${phase}.json`, evidence);
  return { identity: evidence.identity, executable: entry, entries: manifest.entries.length, file };
}

export function verifyKernelSnapshots(before, after) {
  assert.deepEqual(after.identity, before.identity, 'App exact bundle identity changed during the run');
  assert.equal(after.file.sha256, before.file.sha256, 'bundle content inventory changed during the run');
}

function number(value) {
  assert(Number.isFinite(value) && value >= 0, 'invalid Playwright numeric field');
  return value;
}

function redactSuite(suite) {
  const source = 'ordinary-case.spec.mjs';
  assert(suite.title === source && suite.file === source, 'unexpected Playwright suite');
  return { title: suite.title, file: suite.file, specs: suite.specs.map(spec => {
    assert(attempts.has(spec.title) && spec.file === source);
    assert.match(spec.id, /^[a-f0-9]{20}-[a-f0-9]{20}$/);
    return { title: spec.title, id: spec.id, file: spec.file, tests: spec.tests.map(test => {
      assert(test.projectName === project && test.expectedStatus === 'passed');
      return { projectName: test.projectName, expectedStatus: test.expectedStatus, results: test.results.map(result => {
        assert.equal(result.status, attempts.get(spec.title));
        const attachments = result.attachments.filter(item => item.name === 'trace').map(item => {
          assert.equal(item.contentType, 'application/zip');
          return { name: item.name, contentType: item.contentType, path: `${result.status}.zip` };
        });
        return { status: result.status, workerIndex: number(result.workerIndex), parallelIndex: number(result.parallelIndex),
          retry: number(result.retry), duration: number(result.duration), attachments };
      }) };
    }) };
  }) };
}

// Project the native JSON directly. Avoid carrying environment, paths, errors, streams or attachment bodies into evidence.
export function redactPlaywrightReport(report) {
  assert.match(report.config.version, /^\d+\.\d+\.\d+$/);
  const { expected, unexpected, skipped, flaky, duration } = report.stats;
  return { config: { version: report.config.version, workers: number(report.config.workers) },
    suites: report.suites.map(redactSuite),
    stats: { expected: number(expected), unexpected: number(unexpected), skipped: number(skipped), flaky: number(flaky),
      duration: number(duration) } };
}

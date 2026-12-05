import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, realpath, symlink, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { createFixtureSite, syntheticAuthorization } from './site.mjs';

const exec = promisify(execFile);
const local = file => fileURLToPath(new URL(file, import.meta.url));
const repo = await realpath(local('../../../'));
const sharedConfig = 'test/spikes/native-trace-paths/playwright.config.mjs';
const testFile = 'ordinary-case.spec.mjs';
const options = parseArgs({ options: { out: { type: 'string' }, 'legacy-install': { type: 'string' } } }).values;
assert(options.out && options['legacy-install'], 'Provide --out <new directory> and --legacy-install <1.64.0 install root>');
const legacy = await realpath(options['legacy-install']);
await mkdir(resolve(options.out), { mode: 0o700 });
const output = await realpath(options.out);

const digest = async (path, file) => {
  const bytes = await readFile(path);
  return { file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
};
const testsFrom = suite => [...(suite.specs ?? []).flatMap(spec => spec.tests.map(test => ({ title: spec.title, ...test }))),
  ...(suite.suites ?? []).flatMap(testsFrom)];
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  ['PATH', 'HOME', 'TMPDIR', 'SystemRoot', 'USERPROFILE', 'PLAYWRIGHT_BROWSERS_PATH'].includes(key)));
const site = createFixtureSite();
const runs = [];
let origins;

async function record(install, version) {
  const require = createRequire(join(install, 'package.json'));
  const packages = ['@playwright/test', 'playwright', 'playwright-core'];
  const lock = JSON.parse(await readFile(join(install, 'package-lock.json'), 'utf8'));
  const manifests = packages.map(name => {
    const file = require.resolve(name + '/package.json');
    assert(file.startsWith(join(install, 'node_modules') + sep), 'unexpected dependency install');
    assert.equal(require(file).version, version);
    assert.equal(lock.packages['node_modules/' + name].version, version);
    return file;
  });
  const browsersPath = join(dirname(manifests[2]), 'browsers.json');
  const chromium = JSON.parse(await readFile(browsersPath, 'utf8')).browsers.find(browser => browser.name === 'chromium');
  const dir = join(output, version);
  await mkdir(dir, { mode: 0o700 });
  await copyFile(join(repo, sharedConfig), join(dir, 'playwright.config.mjs'));
  await copyFile(local(testFile), join(dir, testFile));
  const dependencies = join(dir, 'node_modules');
  await symlink(join(install, 'node_modules'), dependencies, 'junction');
  const reportPath = join(dir, 'report.json');
  const before = { ...site.requests };
  let exit;
  try {
    await exec(process.execPath, [join(dirname(manifests[0]), 'cli.js'), 'test', '--config', join(dir, 'playwright.config.mjs')], {
      cwd: dir, timeout: 45_000,
      env: { ...childEnv, RAW_TRACE_SITE: origins.origin, NATIVE_TRACE_SPIKE_PROFILE: 'default',
        NATIVE_TRACE_SPIKE_OUTPUT: join(dir, 'results'), PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath },
    });
    exit = 0;
  } catch (error) {
    assert(Number.isInteger(error.code), 'native runner did not exit normally');
    exit = error.code;
  } finally {
    await unlink(dependencies);
  }
  assert.equal(exit, 1, 'ordinary failing run must retain exit 1');
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.deepEqual([report.stats.expected, report.stats.unexpected, report.stats.flaky, report.stats.skipped], [1, 2, 0, 0]);
  const tests = testsFrom(report);
  assert.equal(tests.length, 3);
  const trials = [];
  for (const [title, status] of [['ordinary assertion failure', 'failed'], ['ordinary runner timeout', 'timedOut'],
    ['ordinary passed comparison', 'passed']]) {
    const test = tests.find(row => row.title === title);
    assert(test?.expectedStatus === 'passed' && test.results.length === 1, 'expected one ordinary attempt');
    const result = test.results[0];
    assert.equal(result.status, status);
    assert.equal(result.annotations.find(annotation => annotation.type === 'chromium')?.description, chromium.browserVersion);
    const traces = result.attachments.filter(attachment => attachment.name === 'trace');
    assert.equal(traces.length, status === 'passed' ? 0 : 1);
    if (status === 'passed') {
      trials.push({ title, status });
      continue;
    }
    assert.equal(traces[0].contentType, 'application/zip');
    const archive = await realpath(traces[0].path);
    const within = relative(await realpath(dir), archive);
    assert(within.startsWith('results' + sep) && !isAbsolute(within), 'unexpected result attachment path');
    const { stdout } = await exec('python3', ['-B', local('inspect.py'), archive, dir, version, status,
      origins.origin, origins.assetOrigin], { timeout: 10_000,
      env: { ...childEnv, RAW_TRACE_FIXTURE_AUTHORIZATION: syntheticAuthorization } });
    trials.push({ title, status, artifact: relative(output, archive).split(sep).join('/'), ...JSON.parse(stdout) });
  }
  const requests = Object.fromEntries(Object.entries(site.requests).map(([key, total]) => [key, total - before[key]]));
  assert.deepEqual(requests, { page: 3, authorizedDetails: 3, crossAsset: 3, rejected: 0 });
  const installed = [join(install, 'package-lock.json'), ...manifests, browsersPath,
    join(dirname(manifests[1]), 'lib/worker/workerProcessEntry.js'), join(dirname(manifests[2]), 'lib/coreBundle.js')];
  return { version, chromium, exit, requests, trials, inputs: await Promise.all(installed.map(path =>
    digest(path, relative(install, path).split(sep).join('/')))) };
}

try {
  origins = await site.start();
  runs.push(await record(repo, '1.64.1'));
  runs.push(await record(legacy, '1.64.0'));
} finally {
  await site.close();
}
for (const url of Object.values(origins)) {
  await assert.rejects(fetch(url, { signal: AbortSignal.timeout(1500) }), error => error.cause?.code === 'ECONNREFUSED');
}
const files = ['run.mjs', 'site.mjs', testFile, 'inspect.py'].map(file => relative(repo, local(file)));
files.push(sharedConfig, 'test/spikes/native-trace-paths/inspect.py');
const inputs = await Promise.all(files.map(file => digest(join(repo, file), file)));
const evidence = { node: process.version, platform: process.platform, arch: process.arch, closedListeners: 2, inputs, runs };
await writeFile(join(output, 'evidence.json'), JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
console.log('Two real Playwright producers checked, four original trace archives retained.');

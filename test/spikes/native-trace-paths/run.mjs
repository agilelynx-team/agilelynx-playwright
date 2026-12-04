import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const local = (leaf) => fileURLToPath(new URL(leaf, import.meta.url));
const repo = await realpath(local('../../../'));
const exec = promisify(execFile);
const require = createRequire(import.meta.url);
const testPackage = require.resolve('@playwright/test/package.json');
const runnerPackage = require.resolve('playwright/package.json');
const corePackage = require.resolve('playwright-core/package.json');
for (const packageFile of [testPackage, runnerPackage, corePackage]) assert.equal(require(packageFile).version, '1.64.1');

const options = parseArgs({ options: { out: { type: 'string' } } }).values;
const root = options.out ? resolve(options.out) : await mkdtemp(join(tmpdir(), 'agilelynx-native-trace-paths-'));
if (options.out) await mkdir(root, { mode: 0o700 });
const site = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`<!doctype html><title>Synthetic order</title><button id="review">Review order</button>
    <p role="status" id="state">Order pending</p>
    <script>review.onclick = () => { state.textContent = 'Order reviewed'; };</script>`);
});
site.listen(0, '127.0.0.1');
await once(site, 'listening');
const origin = 'http://127.0.0.1:' + site.address().port + '/';
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name === 'PLAYWRIGHT_BROWSERS_PATH' ||
  !/^(PLAYWRIGHT_|PW_|AGILELYNX_|NODE_OPTIONS$)/.test(name)));
const testsFrom = (suite) => [...(suite.specs ?? []).flatMap(spec => spec.tests.map(test => ({ title: spec.title, ...test }))),
  ...(suite.suites ?? []).flatMap(testsFrom)];
const runs = [];

function verifyArchive(profile, status, inspected) {
  const absolute = (field) => inspected.paths[field]?.absolute ?? 0;
  assert(inspected.actions.browser?.goto > 0 && inspected.actions.browser?.click > 0, 'retained trace lacks the real browser actions');
  assert(absolute('runner.before.stack[].file') > 0 && absolute('stacks.files[]') > 0, 'expected independently recorded path flows');
  assert(inspected.paths['browser.context-options.title']?.fixture > 0, 'expected runner-relative title location');
  if (profile !== 'boxed-step' || status === 'timedOut') {
    assert(absolute('runner.after.error.stack') > 0 && absolute('runner.error.stack[].file') > 0, 'expected the original error paths');
  }
  if (status === 'failed') assert(absolute('browser.after.error.stack') > 0, 'expected the browser error path');
  if (status === 'failed' && profile === 'boxed-step') assert(inspected.paths['runner.before.stack[].file'].stepLabel >= 1);

  if (profile === 'default') {
    assert(inspected.members.source > 0 && inspected.members.attachment > 0);
    assert(inspected.snapshots['screencast-frame'] > 0 && inspected.resources.image > 0);
  } else {
    assert.equal(inspected.members.source, undefined);
    assert.equal(inspected.members.attachment, undefined);
    assert.equal(inspected.snapshots['screencast-frame'], undefined);
  }
  if (profile === 'default' || profile === 'trimmed') {
    assert(inspected.snapshots['frame-snapshot'] > 0 && inspected.records.network > 0 && inspected.resources.html > 0);
  } else {
    assert.equal(inspected.snapshots['frame-snapshot'], undefined);
    assert.equal(inspected.records.network, undefined);
    assert.equal(inspected.resources.html, undefined);
  }
}

try {
  for (const profile of ['default', 'trimmed', 'minimal', 'boxed-step', 'off']) {
    const dir = join(root, profile);
    await mkdir(dir, { mode: 0o700 });
    const reportPath = join(dir, 'report.json');
    let exit;
    try {
      await exec(process.execPath, [join(dirname(testPackage), 'cli.js'), 'test',
        '--config', local('playwright.config.mjs')], {
        cwd: repo, timeout: 45_000,
        env: { ...env, NATIVE_TRACE_SPIKE_PROFILE: profile, NATIVE_TRACE_SPIKE_ORIGIN: origin,
          NATIVE_TRACE_SPIKE_OUTPUT: join(dir, 'state'), PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath },
      });
      exit = 0;
    } catch (result) {
      assert(Number.isInteger(result.code), 'native Playwright did not exit normally');
      exit = result.code;
    }
    assert.equal(exit, 1, profile + ' must retain the original failed-run exit');
    const report = JSON.parse(await readFile(reportPath, 'utf8'));
    assert.deepEqual([report.stats.expected, report.stats.unexpected, report.stats.flaky, report.stats.skipped], [1, 2, 0, 0]);
    const cases = testsFrom(report);
    assert.equal(cases.length, 3);
    const trials = [];
    for (const [title, expected] of [['ordinary assertion failure', 'failed'], ['ordinary runner timeout', 'timedOut'],
      ['ordinary passed comparison', 'passed']]) {
      const test = cases.find(row => row.title === title);
      assert(test && test.expectedStatus === 'passed' && test.results.length === 1);
      const result = test.results[0];
      assert.equal(result.status, expected);
      const traces = result.attachments.filter(a => a.name === 'trace');
      const keep = profile !== 'off' && expected !== 'passed';
      assert.equal(traces.length, keep ? 1 : 0);
      const chromium = result.annotations.find(annotation => annotation.type === 'chromium')?.description;
      const evidence = { title, status: result.status, chromium };
      if (keep) {
        const trace = await realpath(traces[0].path);
        const within = relative(await realpath(dir), trace);
        assert(within && !isAbsolute(within) && within !== '..' && !within.startsWith('..' + sep));
        const { stdout } = await exec('python3', ['-B', local('inspect.py'), trace, repo], { timeout: 10_000 });
        const inspected = JSON.parse(stdout);
        verifyArchive(profile, expected, inspected);
        evidence.artifact = relative(await realpath(root), trace).split(sep).join('/');
        Object.assign(evidence, inspected);
      }
      trials.push(evidence);
    }
    runs.push({ profile, exit, trials });
  }
} finally {
  await new Promise(resolveClose => { site.close(resolveClose); site.closeAllConnections(); });
}
await assert.rejects(fetch(origin, { signal: AbortSignal.timeout(1500) }), error => error.cause?.code === 'ECONNREFUSED');

const paths = [
  'package-lock.json', 'node_modules/playwright/types/test.d.ts', 'node_modules/playwright/lib/worker/workerProcessEntry.js',
  'node_modules/playwright/lib/index.js', 'node_modules/playwright-core/lib/coreBundle.js',
  'node_modules/playwright-core/browsers.json', ...['run.mjs', 'inspect.py', 'playwright.config.mjs', 'ordinary-case.spec.mjs']
    .map(leaf => relative(repo, local(leaf))),
];
const inputs = await Promise.all(paths.map(async file => {
  const raw = await readFile(join(repo, file));
  return { file, bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex') };
}));
await writeFile(join(root, 'evidence.json'), JSON.stringify({
  playwright: '1.64.1', node: process.version, platform: process.platform, arch: process.arch, closedListener: true, inputs, runs,
}, null, 2) + '\n', { mode: 0o600 });
console.log('Five profiles checked. Original trace archives and path-free evidence: ' + root);

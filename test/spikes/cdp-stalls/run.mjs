import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, open, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const exec = promisify(execFile);
const local = name => fileURLToPath(new URL(name, import.meta.url));
const repo = await realpath(local('../../../'));
const modules = await realpath(join(repo, 'node_modules'));
const cli = join(modules, '@playwright/test/cli.js');
const require = createRequire(cli);
const { values } = parseArgs({ options: { out: { type: 'string' }, rounds: { type: 'string', default: '1' } } });
assert(values.out, 'Provide --out <new directory>');
const rounds = Number(values.rounds);
assert(Number.isSafeInteger(rounds) && rounds > 0);
await mkdir(resolve(values.out), { mode: 0o700 });
const output = await realpath(values.out);
const version = require('@playwright/test/package.json').version;
assert.equal(version, '1.64.1');
const { chromium } = require('@playwright/test');
const { stdout: chromiumVersion } = await exec(chromium.executablePath(), ['--version']);

const revisions = { P1: '5613661a31f91022aed406e3c31d3342ca0267d6', P0: '9cf6dc6b5e299453a705dabc3df44ca839b8ad7f' };
const files = ['test/e2e/fixtures.spec.ts', 'test/e2e/fresh-storage.spec.ts', 'test/e2e/layers.spec.ts'];
const titles = [
  'empty chromiumVersion from the app falls back to the browser version',
  'an existing CDP endpoint is usable even when the diagnostic snapshot locks new starts',
  'two workers use two profiles by parallelIndex',
  'stop called on worker teardown',
  'meta attachment present and has no token',
  'worker restart after crash reuses same profile',
  'baseline cookies and localStorage present at test start',
  'other-origin localStorage and popup state cleared',
  'pages a test opened are closed without freshStorage too',
  'viewport and media applied to new page',
  'popup from target=_blank gets the page layer',
];
const grep = '(?:' + titles.join('|') + ')$';
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key === 'PLAYWRIGHT_BROWSERS_PATH' ||
  !/^(AGILELYNX_|PLAYWRIGHT_|PW_|TEST_|NODE_OPTIONS$|DEBUG$|FORCE_COLOR$)/.test(key)));
const digest = async file => {
  const data = await readFile(file);
  return { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
};
const archives = [];
for (const [label, revision] of Object.entries(revisions)) {
  const file = join(output, label + '.tar');
  const source = join(output, label);
  await exec('git', ['archive', '-o', file, revision], { cwd: repo });
  await mkdir(source, { mode: 0o700 });
  await exec('tar', ['-xf', file, '-C', source]);
  await symlink(modules, join(source, 'node_modules'), 'junction');
  archives.push({ label, revision, ...await digest(file) });
}

const runs = [];
for (let round = 1; round <= rounds; round++) {
  for (const label of round % 2 ? ['P1', 'P0'] : ['P0', 'P1']) {
    const dir = join(output, `round-${round}-${label}`);
    await mkdir(dir, { mode: 0o700 });
    const report = join(dir, 'report.json');
    const log = await open(join(dir, 'run.log'), 'wx', 0o600);
    const start = performance.now();
    let exit;
    try {
      const detached = process.platform !== 'win32';
      const child = spawn(process.execPath, [cli, 'test', ...files, '--grep', grep, '--workers=2', '--repeat-each=2',
        '--retries=0', '--reporter=list,json', '--output', join(dir, 'results')], {
        cwd: join(output, label), stdio: ['ignore', log.fd, log.fd], detached,
        env: { ...env, NO_COLOR: '1', NODE_OPTIONS: '--require ' + JSON.stringify(local('witness.cjs')),
          AGILELYNX_CDP_WITNESS_MODULES: modules, AGILELYNX_CDP_WITNESS_DIR: dir, PLAYWRIGHT_JSON_OUTPUT_FILE: report },
      });
      const stop = () => {
        if (detached && child.pid) {
          try { process.kill(-child.pid, 'SIGTERM'); }
          catch (error) { if (error.code !== 'ESRCH') throw error; }
        } else if (child.exitCode === null && child.signalCode === null) child.kill();
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      try { exit = await once(child, 'close'); }
      finally {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        stop();
      }
    } finally { await log.close(); }
    const stats = JSON.parse(await readFile(report, 'utf8')).stats;
    const observations = await Promise.all((await readdir(dir)).filter(name => /^\d+\.jsonl$/.test(name))
      .map(async name => ({ file: name, ...await digest(join(dir, name)) })));
    assert(observations.length > 0, 'CDP witness did not load in the test processes');
    runs.push({ round, label, exit, elapsedMs: Math.round(performance.now() - start), stats, observations,
      report: await digest(report), log: await digest(join(dir, 'run.log')) });
    await writeFile(join(output, 'manifest.json'), JSON.stringify({
      archives, node: process.version, platform: process.platform, arch: process.arch, workers: 2, repeats: 2,
      playwright: version, chromium: chromiumVersion.trim(),
      runDriver: await digest(local('run.mjs')), witness: await digest(local('witness.cjs')), runs,
    }, null, 2) + '\n', { mode: 0o600 });
    console.log(`Round ${round} ${label} exit ${exit[0]}: ${stats.expected} passed, ${stats.unexpected} failed`);
  }
}
if (runs.some(run => run.exit[0] !== 0 || run.exit[1])) process.exitCode = 1;

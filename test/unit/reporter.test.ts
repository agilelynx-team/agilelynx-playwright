import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NewRun, RunPatch, Signal } from '../../src/client.js';
import { setPlatformForTesting } from '../../src/discovery.js';
import { AgilelynxError } from '../../src/errors.js';
import AgilelynxReporter, { chunkSignals, truncateUtf8 } from '../../src/reporter.js';

let dir: string;
let specPath: string;
const savedAppDataDir = process.env['AGILELYNX_APP_DATA_DIR'];
beforeEach(() => {
  // Same on every host: behave like Linux (no default app data dir), as on CI, and give the
  // reporter an explicit app data dir instead of relying on a per-platform default.
  setPlatformForTesting('linux');
  vi.useFakeTimers();
  dir = mkdtempSync(join(tmpdir(), 'agilelynx-reporter-'));
  process.env['AGILELYNX_APP_DATA_DIR'] = join(dir, 'app-data');
  specPath = join(dir, 'a.env.json');
  writeFileSync(specPath, JSON.stringify({ version: 1, name: 'a', kernelMajor: 152, profiles: ['qa-a'] }));
});
afterEach(() => {
  setPlatformForTesting(undefined);
  if (savedAppDataDir === undefined) delete process.env['AGILELYNX_APP_DATA_DIR'];
  else process.env['AGILELYNX_APP_DATA_DIR'] = savedAppDataDir;
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

interface Stub {
  createRun: ReturnType<typeof vi.fn>;
  patchRun: ReturnType<typeof vi.fn>;
  postSignals: ReturnType<typeof vi.fn>;
}
function stubClient(over: Partial<Stub> = {}): Stub {
  return {
    createRun: vi.fn(async (_b: NewRun) => 'run-1'),
    patchRun: vi.fn(async (_id: string, _b: RunPatch) => undefined),
    postSignals: vi.fn(async (_id: string, _s: Signal[]) => undefined),
    ...over,
  };
}

const config = (projects: unknown[] = [{ name: 'p1', use: { agilelynx: { envSpec: 'a.env.json' } } }]): any => ({
  configFile: join(dir, 'playwright.config.ts'),
  rootDir: dir,
  workers: 2,
  version: '1.64.0',
  projects,
});
const suite = (tests: unknown[] = [], names: string[] = ['p1', 'p2', 'plain']): any => ({
  allTests: () => tests,
  suites: names.map((n) => ({ project: () => ({ name: n }) })),
});

function mkTest(n: number, project = 'p1'): any {
  return {
    id: `t${n}`,
    titlePath: () => ['', project, 'f.spec.ts', `case ${n}`],
    location: { file: join(dir, 'f.spec.ts'), line: 3 },
    expectedStatus: 'passed',
    parent: { project: () => ({ name: project }) },
    outcome: () => 'expected',
  };
}
function mkResult(over: Record<string, unknown> = {}): any {
  return { status: 'passed', duration: 10, retry: 0, parallelIndex: 0, attachments: [], ...over };
}
const metaAttachment = (m: object) => ({
  name: 'agilelynx-meta', contentType: 'application/json', body: Buffer.from(JSON.stringify(m)),
});

async function started(client: Stub, opts: Record<string, unknown> = {}, cfg = config()) {
  const connect = vi.fn(async (_dir: string) => client);
  const r = new AgilelynxReporter({ connect, ...opts } as any);
  await r.onBegin(cfg, suite());
  return { r, connect };
}

describe('registration', () => {
  it('registers the run with project env spec', async () => {
    const c = stubClient();
    const { connect } = await started(c);
    expect(connect).toHaveBeenCalledWith(join(dir, 'app-data'));
    expect(c.createRun).toHaveBeenCalledTimes(1);
    const body = c.createRun.mock.calls[0]![0] as NewRun;
    expect(body).toMatchObject({
      workers: 2,
      playwrightVersion: '1.64.0',
      projects: [{ project: 'p1', envSpecPath: specPath, kernelMajor: 152, profiles: ['qa-a'], mode: 'agilelynx' }],
    });
    expect(body.packageVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(body.projects[0]!.envSpec).toMatchObject({ name: 'a' });
  });

  it('is a no-op without agilelynx projects', async () => {
    const c = stubClient();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { r, connect } = await started(c, {}, config([{ name: 'plain', use: {} }]));
    r.onTestEnd(mkTest(1), mkResult());
    await expect(r.onEnd({ status: 'passed' } as any)).resolves.toBeUndefined();
    expect(connect).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns once and goes quiet when the app is unavailable', async () => {
    const c = stubClient();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const connect = vi.fn(async () => {
      throw new AgilelynxError('app_not_running', '无法连接', "打开 Agilelynx 应用");
    });
    const r = new AgilelynxReporter({ connect } as any);
    await r.onBegin(config(), suite());
    r.onTestEnd(mkTest(1), mkResult());
    await r.onEnd({ status: 'passed' } as any);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/^\[agilelynx\] 未登记本次运行：/);
    expect(c.createRun).not.toHaveBeenCalled();
  });

  it('env_spec_invalid from the app: one warning with the message', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = stubClient({
      createRun: vi.fn(async () => { throw new AgilelynxError('env_spec_invalid', 'project p1：profiles 为空', 'fix'); }),
    });
    await started(c);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('profiles 为空');
  });

  it('invalid local env spec: one warning, no app calls', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeFileSync(specPath, JSON.stringify({ version: 1, name: 'a', kernelMajor: 152, profiles: [], bogus: 1 }));
    const c = stubClient();
    const { connect } = await started(c);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(connect).not.toHaveBeenCalled();
  });

  it('AGILELYNX_ENV overrides every project, resolved against the config dir', async () => {
    writeFileSync(join(dir, 'b.env.json'), JSON.stringify({ version: 1, name: 'b', kernelMajor: 152, profiles: ['qa-b'] }));
    vi.stubEnv('AGILELYNX_ENV', 'b.env.json');
    const c = stubClient();
    await started(c);
    vi.unstubAllEnvs();
    const body = c.createRun.mock.calls[0]![0] as NewRun;
    expect(body.projects[0]!.profiles).toEqual(['qa-b']);
    expect(body.projects[0]!.envSpecPath).toBe(join(dir, 'b.env.json'));
  });

  it('registers only the projects being run', async () => {
    const c = stubClient();
    const r = new AgilelynxReporter({ connect: async () => c } as any);
    await r.onBegin(config([
      { name: 'p1', use: { agilelynx: { envSpec: 'a.env.json' } } },
      { name: 'p2', use: { agilelynx: { envSpec: 'a.env.json' } } },
    ]), suite([], ['p2']));
    expect((c.createRun.mock.calls[0]![0] as NewRun).projects.map((p) => p.project)).toEqual(['p2']);
  });

  it('connects with the first project appDataDir', async () => {
    const c = stubClient();
    const { connect } = await started(c, {}, config([
      { name: 'p1', use: { agilelynx: { envSpec: 'a.env.json', appDataDir: '/x/one' } } },
      { name: 'p2', use: { agilelynx: { envSpec: 'a.env.json', appDataDir: '/x/two' } } },
    ]));
    expect(connect).toHaveBeenCalledWith('/x/one');
  });
});

describe('signals', () => {
  it('batches at 50', async () => {
    const c = stubClient();
    const { r } = await started(c);
    for (let i = 0; i < 49; i++) r.onTestEnd(mkTest(i), mkResult());
    await vi.advanceTimersByTimeAsync(1);
    expect(c.postSignals).not.toHaveBeenCalled();
    r.onTestEnd(mkTest(49), mkResult());
    await vi.advanceTimersByTimeAsync(1);
    expect(c.postSignals).toHaveBeenCalledTimes(1);
    const sent = c.postSignals.mock.calls[0]![1] as Signal[];
    expect(sent).toHaveLength(50);
    expect(sent.map((s) => s.seq)).toEqual([...Array(50).keys()]);
  });

  it('flushes after 2000 ms', async () => {
    const c = stubClient();
    const { r } = await started(c);
    for (let i = 0; i < 3; i++) r.onTestEnd(mkTest(i), mkResult());
    await vi.advanceTimersByTimeAsync(1999);
    expect(c.postSignals).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(c.postSignals).toHaveBeenCalledTimes(1);
    expect(c.postSignals.mock.calls[0]![1]).toHaveLength(3);
  });

  it('never posts more than 500 signals at once', async () => {
    const c = stubClient();
    const { r } = await started(c, { flushCount: 5000 });
    for (let i = 0; i < 1200; i++) r.onTestEnd(mkTest(i), mkResult());
    await r.onEnd({ status: 'passed' } as any);
    expect(c.postSignals.mock.calls.map((x) => (x[1] as Signal[]).length)).toEqual([500, 500, 200]);
  });

  it('chunkSignals splits on 2 MiB', () => {
    const big = (seq: number): Signal => ({ seq, errorMessage: 'x'.repeat(700 * 1024) });
    const chunks = chunkSignals([big(0), big(1), big(2), big(3)]);
    expect(chunks.map((x) => x.length)).toEqual([2, 2]);
    for (const ch of chunks) expect(Buffer.byteLength(JSON.stringify({ signals: ch }))).toBeLessThanOrEqual(2 * 1024 * 1024);
  });

  it('builds the signal from test, result and meta', async () => {
    const c = stubClient();
    const { r } = await started(c);
    const err = { message: 'boom' };
    r.onTestEnd(mkTest(7), mkResult({
      status: 'failed', duration: 123, retry: 1, parallelIndex: 1, error: err,
      attachments: [
        metaAttachment({ project: 'p1', profileName: 'qa-a', kernelBuild: 5, chromiumVersion: '152.0', mode: 'agilelynx', consoleErrors: 2, failedRequests: 3 }),
        { name: 'trace', path: '/abs/trace.zip', contentType: 'application/zip', body: Buffer.from('x') },
        { name: 'inline', contentType: 'text/plain', body: Buffer.from('y') },
      ],
    }));
    await r.onEnd({ status: 'failed' } as any);
    expect(c.postSignals.mock.calls[0]![1]).toEqual([{
      seq: 0, testId: 't7', titlePath: ['', 'p1', 'f.spec.ts', 'case 7'], file: 'f.spec.ts', line: 3,
      project: 'p1', status: 'failed', expectedStatus: 'passed', durationMs: 123, retry: 1, parallelIndex: 1,
      profileName: 'qa-a', errorMessage: 'boom', consoleErrors: 2, failedRequests: 3,
      attachments: [{ name: 'trace', path: '/abs/trace.zip', contentType: 'application/zip' }],
    }]);
  });

  it('sends null profile and counters when meta is missing', async () => {
    const c = stubClient();
    const { r } = await started(c);
    r.onTestEnd(mkTest(1), mkResult());
    await r.onEnd({ status: 'passed' } as any);
    expect(c.postSignals.mock.calls[0]![1][0]).toMatchObject({
      profileName: null, consoleErrors: null, failedRequests: null, errorMessage: null, attachments: [],
    });
    expect(c.patchRun.mock.calls.some((x) => (x[1] as RunPatch).projects)).toBe(false);
  });

  it('patches the project once on its first meta', async () => {
    const c = stubClient();
    const { r } = await started(c);
    const m = { project: 'p1', profileName: null, kernelBuild: undefined, chromiumVersion: undefined, mode: 'fallback', consoleErrors: 0, failedRequests: 0 };
    r.onTestEnd(mkTest(1), mkResult({ attachments: [metaAttachment(m)] }));
    r.onTestEnd(mkTest(2), mkResult({ attachments: [metaAttachment(m)] }));
    await r.onEnd({ status: 'passed' } as any);
    const patches = c.patchRun.mock.calls.map((x) => x[1] as RunPatch).filter((p) => p.projects);
    expect(patches).toEqual([{ projects: [{ project: 'p1', mode: 'fallback' }] }]);
  });

  it('a failed POST warns once and never throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = stubClient({ postSignals: vi.fn(async () => { throw new Error('down'); }) });
    const { r } = await started(c, { flushCount: 1 });
    r.onTestEnd(mkTest(1), mkResult());
    r.onTestEnd(mkTest(2), mkResult());
    await expect(r.onEnd({ status: 'passed' } as any)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('onEnd', () => {
  it('flushes, then patches status, endedAt and totals', async () => {
    vi.setSystemTime(new Date(1_767_225_600_000));
    const c = stubClient();
    const order: string[] = [];
    c.postSignals.mockImplementation(async () => { order.push('signals'); });
    c.patchRun.mockImplementation(async () => { order.push('patch'); });
    const tests = [mkTest(1), mkTest(2), mkTest(3), mkTest(4)];
    (tests[1] as any).outcome = () => 'unexpected';
    (tests[2] as any).outcome = () => 'flaky';
    (tests[3] as any).outcome = () => 'skipped';
    const r = new AgilelynxReporter({ connect: async () => c } as any);
    await r.onBegin(config(), suite(tests));
    r.onTestEnd(tests[0], mkResult());
    await r.onEnd({ status: 'failed' } as any);
    expect(order).toEqual(['signals', 'patch']);
    expect(c.patchRun).toHaveBeenLastCalledWith('run-1', {
      status: 'failed', endedAt: 1_767_225_600, totals: { passed: 1, failed: 1, flaky: 1, skipped: 1 },
    });
  });

  it('onEnd flush bounded by 5s', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const c = stubClient({ postSignals: vi.fn(() => new Promise<void>(() => {})) });
    const { r } = await started(c);
    r.onTestEnd(mkTest(1), mkResult());
    let done = false;
    const p = r.onEnd({ status: 'passed' } as any).then((v) => { done = true; return v; });
    await vi.advanceTimersByTimeAsync(4999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('printsToStdio is false', () => {
    expect(new AgilelynxReporter().printsToStdio()).toBe(false);
  });
});

describe('truncateUtf8', () => {
  it('error message truncated on char boundary', () => {
    for (const unit of ['é', '日', '😀', 'a']) {
      const s = unit.repeat(5000);
      const t = truncateUtf8(s, 4096);
      expect(Buffer.byteLength(t)).toBeLessThanOrEqual(4096);
      expect(Buffer.byteLength(t)).toBeGreaterThan(4096 - 4);
      expect(t).not.toContain('�');
      expect(s.startsWith(t)).toBe(true);
    }
    expect(truncateUtf8('short', 4096)).toBe('short');
  });

  it('strips ANSI escapes before truncating', async () => {
    const c = stubClient();
    const { r } = await started(c);
    const colored = `\u001b[31mError:\u001b[39m \u001b[2mexpected\u001b[22m ` + `\u001b[32m日\u001b[39m`.repeat(3000);
    r.onTestEnd(mkTest(1), mkResult({ error: { message: colored } }));
    r.onTestEnd(mkTest(2), mkResult({ error: { message: '\u001b[31mred\u001b[39m' } }));
    await r.onEnd({ status: 'failed' } as any);
    const [a, b] = c.postSignals.mock.calls[0]![1] as Signal[];
    expect(b!.errorMessage).toBe('red');
    expect(a!.errorMessage).not.toContain('\u001b');
    expect(a!.errorMessage!.startsWith('Error: expected 日')).toBe(true);
    expect(Buffer.byteLength(a!.errorMessage!)).toBeLessThanOrEqual(4096);
    expect(Buffer.byteLength(a!.errorMessage!)).toBeGreaterThan(4093);
  });

  it('truncates the reported error message', async () => {
    const c = stubClient();
    const { r } = await started(c);
    r.onTestEnd(mkTest(1), mkResult({ error: { message: '日'.repeat(3000) } }));
    await r.onEnd({ status: 'failed' } as any);
    const msg = (c.postSignals.mock.calls[0]![1][0] as Signal).errorMessage!;
    expect(Buffer.byteLength(msg)).toBe(4095);
  });
});

import { test, expect, chromium } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCdpBrowser, type CdpBrowser } from '../cdp-browser.js';
import { spawnPlaywright } from '../child-run.js';
import { startFakeApp, type FakeApp } from '../fake-app.js';

test('synthetic first teardown samples owned live pages before the reporter without changing failure or retry', async () => {
  test.setTimeout(60000);
  const root = await mkdtemp(join(tmpdir(), 'agilelynx-m3-test-'));
  const sites = [0, 1].map(() => createServer((_, result) =>
    result.writeHead(200, { 'content-type': 'text/html' }).end('<title>synthetic</title>')));
  const storageMark = randomUUID();
  const errorMark = randomUUID();
  const browsers: CdpBrowser[] = [];
  let app: FakeApp | undefined;
  try {
    const origins = await Promise.all(sites.map(async (site) => {
      await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
    }));
    browsers.push(await startCdpBrowser());
    browsers.push(await startCdpBrowser());
    const probe = await chromium.connectOverCDP(browsers[0]!.endpoint);
    const major = Number(probe.version().split('.')[0]);
    await probe.close();
    app = await startFakeApp({
      profiles: [
        { id: 'p-a', name: 'qa-a', kernelMajor: major, running: false, hasBaseline: false },
        { id: 'p-b', name: 'qa-b', kernelMajor: major, running: false, hasBaseline: false },
      ],
    });
    app.setCdpEndpoint(browsers[0]!.endpoint, 'p-a');
    app.setCdpEndpoint(browsers[1]!.endpoint, 'p-b');
    const spec = join(root, 'spec.json');
    const eventsFile = join(root, 'stage.jsonl');
    await writeFile(spec, JSON.stringify({ version: 1, name: 'failure-attempt', kernelMajor: major, profiles: ['qa-a', 'qa-b'] }));
    const child = await spawnPlaywright({
      config: fileURLToPath(new URL('./projects/failure-attempt/playwright.config.ts', import.meta.url)),
      workers: 2, outDir: join(root, 'out'), reportFile: join(root, 'report.json'),
      env: { AGILELYNX_APP_DATA_DIR: app.dir, AGILELYNX_ENV: spec, M3_EVENT_FILE: eventsFile,
        M3_ORIGIN: origins[0]!, M3_OTHER_ORIGIN: origins[1]!, M3_STORAGE_MARK: storageMark, M3_ERROR_MARK: errorMark },
    });
    expect(child.code, child.out).toBe(1);
    expect(child.results.map(({ title, status }) => `${title}: ${status}`).sort()).toEqual([
      'context-only failure with inaccessible pages: failed', 'context-only failure with inaccessible pages: failed',
      'page failure then clean retry: failed', 'page failure then clean retry: passed',
    ]);
    const eventsText = await readFile(eventsFile, 'utf8');
    const events = eventsText.trim().split('\n').map((line) => JSON.parse(line));
    const page = events.filter((event) => event.title === 'page failure then clean retry');
    const initial = page.filter((event) => event.retry === 0);
    expect(initial.map(({ entry }) => entry)).toEqual(['page', 'context', 'reporter']);
    for (const event of initial.slice(0, 2)) {
      expect(event).toMatchObject({ sameSample: true, kind: 'sampled', reads: ['main', 'sibling'],
        pages: [{ id: 'main', kind: 'read', independent: true }, { id: 'sibling', kind: 'read', independent: true }] });
    }
    const retry = page.find((event) => event.retry === 1 && event.entry === 'page');
    expect(retry).toMatchObject({ kind: 'skipped', reads: [], profile: initial[0].profile, slot: initial[0].slot });
    expect(retry.worker).not.toBe(initial[0].worker);

    const context = events.filter((event) => event.title === 'context-only failure with inaccessible pages' && event.retry === 0);
    expect(context.map(({ entry }) => entry)).toEqual(['context', 'reporter']);
    expect(context[0]).toMatchObject({ kind: 'sampled', reads: ['context', 'broken'],
      pages: [{ id: 'context', kind: 'read', independent: true }, { id: 'foreign', kind: 'outside_origin' },
        { id: 'closed', kind: 'closed' }, { id: 'broken', kind: 'read_failed' }] });
    expect(new Set([initial[0].slot, context[0].slot])).toEqual(new Set([0, 1]));
    for (const event of [initial[0], context[0]]) {
      expect(event.profile).toBe(['p-a', 'p-b'][event.slot]);
    }
    const messages = child.results.flatMap(({ errors }) => errors).join('\n');
    expect(messages).toContain('original page failure');
    expect(messages).toContain('original context failure');
    expect(app.runs.size).toBe(1);
    const signals = [...app.runs.values()].flatMap((run) => [...run.signals.values()]);
    const reported = events.filter((event) => event.entry === 'reporter');
    expect(reported).toHaveLength(4);
    expect(signals).toHaveLength(4);
    expect(signals).toEqual(expect.arrayContaining(reported.map((event) => expect.objectContaining({
      testId: event.testId, status: event.status, retry: event.retry, parallelIndex: event.slot,
      profileName: ['qa-a', 'qa-b'][event.slot],
    }))));
    const attachments = signals.flatMap((signal) => signal.attachments ?? []);
    expect(attachments.map(({ name }) => name).sort()).toEqual(['error-context', 'error-context', 'error-context', 'screenshot']);
    const errorContexts = await Promise.all(attachments.filter(({ name }) => name === 'error-context')
      .map(({ path }) => readFile(path!, 'utf8')));
    for (const text of [eventsText, child.reportText, child.out, JSON.stringify(signals), ...errorContexts]) {
      expect(text.includes(storageMark), 'synthetic state appeared in a normal output').toBe(false);
      expect(text.includes(errorMark), 'capture error detail appeared in a normal output').toBe(false);
      expect(text.includes(app.token), 'the local test API token appeared in a normal output').toBe(false);
    }
  } finally {
    await app?.close();
    await Promise.all(browsers.map((browser) => browser.close()));
    await Promise.all(sites.filter((site) => site.listening).map((site) => new Promise<void>((resolve) => site.close(() => resolve()))));
    await rm(root, { recursive: true, force: true });
  }
});

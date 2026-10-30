import { EventEmitter } from 'node:events';
import type { Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { wrapGoto } from '../../src/layers.js';

type Step = (page: StubPage) => Promise<null>;
const ok = (url: string): Step => async (p) => {
  p.current = url;
  return null;
};
const fail = (message: string, opts: { download?: boolean; commit?: string } = {}): Step => async (p) => {
  if (opts.download) p.emit('download', {});
  if (opts.commit) p.current = opts.commit;
  throw new Error(message);
};
const ABORTED = (url: string) => `page.goto: net::ERR_ABORTED at ${url}`;

/** Just enough of a Page for wrapGoto: goto, url(), on/off('download'). */
class StubPage extends EventEmitter {
  current = 'about:blank';
  calls: { url: string; options: unknown }[] = [];
  constructor(private script: Step[]) {
    super();
  }
  goto = async (url: string, options?: unknown): Promise<null> => {
    this.calls.push({ url, options });
    const step = this.script.shift() ?? ok(url);
    return step(this);
  };
  url(): string {
    return this.current;
  }
}

function wrapped(script: Step[], baseUrl?: string): { stub: StubPage; page: Page } {
  const stub = new StubPage(script);
  const page = stub as unknown as Page;
  wrapGoto(page, baseUrl);
  return { stub, page };
}

const URL_A = 'http://127.0.0.1:1/a';

describe('wrapGoto: first navigation ERR_ABORTED retry', () => {
  it('retries the first goto once on net::ERR_ABORTED while still on about:blank', async () => {
    const { stub, page } = wrapped([fail(ABORTED(URL_A)), ok(URL_A)]);
    await expect(page.goto(URL_A, { timeout: 5000 })).resolves.toBeNull();
    expect(stub.calls).toEqual([{ url: URL_A, options: { timeout: 5000 } }, { url: URL_A, options: { timeout: 5000 } }]);
    expect(stub.listenerCount('download')).toBe(0);
  });

  it('retries only once: a second ERR_ABORTED is thrown', async () => {
    const { stub, page } = wrapped([fail(ABORTED(URL_A)), fail(ABORTED(URL_A))]);
    await expect(page.goto(URL_A)).rejects.toThrow('net::ERR_ABORTED');
    expect(stub.calls).toHaveLength(2);
  });

  it('no retry after the first navigation', async () => {
    const { stub, page } = wrapped([ok(URL_A), fail(ABORTED(URL_A))]);
    await page.goto(URL_A);
    stub.current = 'about:blank'; // even back on about:blank, it is no longer the first goto
    await expect(page.goto(URL_A)).rejects.toThrow('net::ERR_ABORTED');
    expect(stub.calls).toHaveLength(2);
  });

  it('a failed first goto still counts as the first navigation', async () => {
    const { stub, page } = wrapped([fail('page.goto: net::ERR_CONNECTION_REFUSED'), fail(ABORTED(URL_A))]);
    await expect(page.goto(URL_A)).rejects.toThrow('ERR_CONNECTION_REFUSED');
    await expect(page.goto(URL_A)).rejects.toThrow('net::ERR_ABORTED');
    expect(stub.calls).toHaveLength(2);
  });

  it('no retry when a download began during the goto (Chromium reports it as ERR_ABORTED)', async () => {
    const { stub, page } = wrapped([fail(ABORTED(URL_A), { download: true })]);
    await expect(page.goto(URL_A)).rejects.toThrow('net::ERR_ABORTED');
    expect(stub.calls).toHaveLength(1);
    expect(stub.listenerCount('download')).toBe(0);
  });

  it('no retry when the page left about:blank', async () => {
    const { stub, page } = wrapped([fail(ABORTED(URL_A), { commit: 'http://127.0.0.1:1/elsewhere' })]);
    await expect(page.goto(URL_A)).rejects.toThrow('net::ERR_ABORTED');
    expect(stub.calls).toHaveLength(1);
  });

  it('no retry on other errors', async () => {
    for (const msg of ['page.goto: net::ERR_CONNECTION_REFUSED at x', 'page.goto: Timeout 30000ms exceeded.', 'page.goto: net::ERR_FAILED']) {
      const { stub, page } = wrapped([fail(msg)]);
      await expect(page.goto(URL_A)).rejects.toThrow(msg);
      expect(stub.calls, msg).toHaveLength(1);
    }
  });
});

describe('wrapGoto: baseUrl', () => {
  it('relative URLs resolve against baseUrl, absolute ones are untouched, retry uses the resolved URL', async () => {
    const base = 'http://127.0.0.1:1/app/';
    const { stub, page } = wrapped([fail(ABORTED('x')), ok('x')], base);
    await page.goto('login');
    await page.goto('/root');
    await page.goto('https://example.test/x');
    await page.goto('about:blank');
    expect(stub.calls.map((c) => c.url)).toEqual([
      'http://127.0.0.1:1/app/login',
      'http://127.0.0.1:1/app/login',
      'http://127.0.0.1:1/root',
      'https://example.test/x',
      'about:blank',
    ]);
  });

  it('without baseUrl the URL is passed through as is', async () => {
    const { stub, page } = wrapped([]);
    await page.goto('/rel');
    expect(stub.calls.map((c) => c.url)).toEqual(['/rel']);
  });
});

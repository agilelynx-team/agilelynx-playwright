import { describe, expect, it } from 'vitest';
import { gotoRetryingAbort } from '../../src/storage.js';

function fakePage(failures: string[]) {
  const calls: string[] = [];
  return {
    calls,
    goto: async (url: string) => {
      calls.push(url);
      const f = failures.shift();
      if (f) throw new Error(`page.goto: ${f} at ${url}`);
      return null;
    },
  };
}

describe('gotoRetryingAbort', () => {
  it('retries once on net::ERR_ABORTED', async () => {
    const page = fakePage(['net::ERR_ABORTED']);
    await gotoRetryingAbort(page as never, 'http://localhost:1/');
    expect(page.calls).toEqual(['http://localhost:1/', 'http://localhost:1/']);
  });

  it('gives up after the second ERR_ABORTED', async () => {
    const page = fakePage(['net::ERR_ABORTED', 'net::ERR_ABORTED']);
    await expect(gotoRetryingAbort(page as never, 'http://localhost:1/')).rejects.toThrow('net::ERR_ABORTED');
    expect(page.calls).toHaveLength(2);
  });

  it('does not retry other errors', async () => {
    const page = fakePage(['net::ERR_CONNECTION_REFUSED']);
    await expect(gotoRetryingAbort(page as never, 'http://localhost:1/')).rejects.toThrow('ERR_CONNECTION_REFUSED');
    expect(page.calls).toHaveLength(1);
  });
});

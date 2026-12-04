import { appendFileSync } from 'node:fs';
import type { FullResult } from '@playwright/test/reporter';
import Reporter from '@agilelynx/playwright/reporter';

export default class TimedReporter extends Reporter {
  async onEnd(result: FullResult) {
    const start = performance.now();
    const output = await super.onEnd(result);
    appendFileSync(process.env.A5_WIRE!, JSON.stringify({ event: 'reporter', state: result.status,
      elapsedMs: performance.now() - start }) + '\n', { mode: 0o600 });
    return output;
  }
}

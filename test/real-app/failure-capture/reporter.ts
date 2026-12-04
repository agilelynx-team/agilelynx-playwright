import { appendFileSync } from 'node:fs';
import type { FullResult } from '@playwright/test/reporter';
import Reporter from '@agilelynx/playwright/reporter';

export default class TimedReporter extends Reporter {
  async onEnd(result: FullResult) {
    const before = performance.now();
    const output = await super.onEnd(result);
    appendFileSync(process.env.M3_OBSERVATIONS!, JSON.stringify({ type: 'reporter', status: result.status,
      elapsed: performance.now() - before }) + '\n', { mode: 0o600 });
    return output;
  }
}

import { writeFileSync } from 'node:fs';
import type { FullResult } from '@playwright/test/reporter';
import AgilelynxReporter from '@agilelynx/playwright/reporter';

export default class TimedReporter extends AgilelynxReporter {
  override async onEnd(result: FullResult): Promise<undefined> {
    const start = performance.now();
    const value = await super.onEnd(result);
    writeFileSync(process.env.AGILELYNX_J1_TIMING!, JSON.stringify({ reporterEndMs: performance.now() - start }));
    return value;
  }
}

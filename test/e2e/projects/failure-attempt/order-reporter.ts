import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { appendFileSync } from 'node:fs';

export default class OrderReporter implements Reporter {
  onTestEnd(test: TestCase, result: TestResult): void {
    appendFileSync(process.env.M3_EVENT_FILE!, JSON.stringify({
      entry: 'reporter', testId: test.id, title: test.title, retry: result.retry,
      slot: result.parallelIndex, worker: result.workerIndex, status: result.status,
    }) + '\n');
  }
}

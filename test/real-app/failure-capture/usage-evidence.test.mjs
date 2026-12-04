import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyUsageIdentities } from './usage-evidence.mjs';

const starts = [{ worker: 0, usageFingerprint: 'first' }, { worker: 2, usageFingerprint: 'retry' }];
const persisted = [{ worker_index: 0, usageFingerprint: 'first' }, { worker_index: 2, usageFingerprint: 'retry' }];

test('returned Usage must match the durable worker even if a successful retry never stages', () => {
  verifyUsageIdentities(starts, [], persisted);
  assert.throws(() => verifyUsageIdentities([starts[0], { worker: 2, usageFingerprint: 'incorrect' }], [], persisted),
    /match the persisted Usage/);
  assert.throws(() => verifyUsageIdentities([starts[0], { worker: 2, usageFingerprint: 'first' }], [], persisted),
    /distinct Usage/);
});

test('confirmation cannot substitute another worker’s Usage', () => {
  verifyUsageIdentities(starts, [starts[1]], persisted);
  assert.throws(() => verifyUsageIdentities(starts, [{ worker: 2, usageFingerprint: 'first' }], persisted),
    /preserve the original Usage/);
});

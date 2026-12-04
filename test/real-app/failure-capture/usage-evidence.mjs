import assert from 'node:assert/strict';

export function verifyUsageIdentities(starts, confirmations, persistedUsages) {
  const workerUsage = new Map(starts.map((row) => [row.worker, row.usageFingerprint]));
  assert.equal(workerUsage.size, starts.length, 'each actual worker must have one initial start');
  assert.equal(new Set(workerUsage.values()).size, starts.length, 'each start must return a distinct Usage');
  assert.equal(persistedUsages.length, starts.length, 'each initial start must have one persisted Usage');
  for (const row of persistedUsages) {
    assert(row.usageFingerprint && workerUsage.get(row.worker_index) === row.usageFingerprint,
      'start response Usage must match the persisted Usage of the same worker');
  }
  for (const row of confirmations) {
    assert(row.usageFingerprint && workerUsage.get(row.worker) === row.usageFingerprint,
      'a same-key confirmation must preserve the original Usage');
  }
}

import assert from 'node:assert/strict';

const group = String.raw`/v1/workspaces/[^/]+/groups/[^/]+`;
const patterns = {
  uploads: new RegExp(`^POST ${group}/uploads$`),
  partWrites: new RegExp(`^PUT ${group}/uploads/[^/]+/parts/[0-9]+$`),
  completed: new RegExp(`^POST ${group}/uploads/[^/]+/complete$`),
  appDownloads: new RegExp(`^GET ${group}/blobs/[^/]+/parts/[0-9]+$`),
};

export function verifyWorkerTraffic(requests) {
  assert(requests && typeof requests === 'object' && !Array.isArray(requests), 'missing Worker request counters');
  const entries = Object.entries(requests);
  assert(entries.every(([, count]) => Number.isSafeInteger(count) && count >= 0), 'invalid Worker request counters');
  const observed = Object.fromEntries(Object.entries(patterns).map(([operation, pattern]) => [
    operation, entries.reduce((total, [path, count]) => total + (pattern.test(path) ? count : 0), 0),
  ]));
  assert.deepEqual(observed, { uploads: 1, partWrites: 2, completed: 1, appDownloads: 2 },
    'expected exactly one app upload and two app part reads');
  return observed;
}

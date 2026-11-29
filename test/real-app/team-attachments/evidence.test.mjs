import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyWorkerTraffic } from './cloud-traffic.mjs';
import { assertDownloadedBytes, fixtureBytes, partSize } from './wire.mjs';

test('attachment verification rejects a second part copied from offset zero', () => {
  const expected = fixtureBytes('fixed attachment offset control');
  assert.equal(expected.length, partSize + 257);
  assertDownloadedBytes(expected, expected);

  const wrongOffset = Buffer.from(expected);
  expected.copy(wrongOffset, partSize, 0, 257);
  assert.throws(() => assertDownloadedBytes(wrongOffset, expected), /app download differs from the original bytes/);
});

const scope = '/v1/workspaces/test-workspace/groups/test-group';
const goodTraffic = {
  [`POST ${scope}/uploads`]: 1,
  [`PUT ${scope}/uploads/approved/parts/0`]: 1,
  [`PUT ${scope}/uploads/approved/parts/1`]: 1,
  [`POST ${scope}/uploads/approved/complete`]: 1,
  [`GET ${scope}/blobs/private/parts/0`]: 1,
  [`GET ${scope}/blobs/private/parts/1`]: 1,
};

test('the fixture acceptance gate rejects an extra upload even if it never attaches', () => {
  assert.deepEqual(verifyWorkerTraffic(goodTraffic), { uploads: 1, partWrites: 2, completed: 1, appDownloads: 2 });
  const extra = { ...goodTraffic, 'POST /v1/workspaces/extra/groups/orphan/uploads': 1 };
  assert.throws(() => verifyWorkerTraffic(extra), /expected exactly one app upload/);
});

test('fixture acceptance requires observed Worker counters', () => {
  assert.throws(() => verifyWorkerTraffic(undefined), /missing Worker request counters/);
});

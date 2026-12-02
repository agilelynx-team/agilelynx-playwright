import assert from 'node:assert/strict';
import test from 'node:test';
import { observeIssuerState, verifyIssuerTraffic } from './observation.mjs';

const now = 1_800_000_000;
const state = {
  fixture_version: 'dev-issuer-http-v1', ready: true, clock_mode: 'wall', ticket_ttl_seconds: 60,
  now, tickets_fault: 'off', gate: null, requests: {},
};
const pair = (attempted, forwarded) => ({ attempted, forwarded });
const snapshot = (attempted, forwarded, upstream) => ({
  relay: { activate: pair(0, 0), tickets: pair(attempted, forwarded) },
  issuer: { activate: 1, tickets: upstream },
});

test('reads measured wall time, gate, and named counters without retaining a raw response', () => {
  assert.deepEqual(observeIssuerState({ ...state,
    gate: { entered: true, path: '/v1/tickets', at: 'response' },
    requests: { 'POST /v1/tickets': 2, 'POST /v1/devices/activate': 1, 'GET /v1/account': 4 },
  }, { now, ttl: 60 }), {
    now, ticketsFault: 'off', renewalGateEntered: true, requests: { activate: 1, tickets: 2 },
  });
  for (const invalid of [
    { requests: undefined }, { requests: { 'POST /v1/tickets': -1 } },
    { fixture_version: 'tw1-http-v1' }, { now: now - 10 }, { clock_mode: 'frozen' },
    { ticket_ttl_seconds: 30 }, { ready: false },
  ]) assert.throws(() => observeIssuerState({ ...state, ...invalid }, { now, ttl: 60 }));
});

test('counts distinguish cache hit, disconnected renewal and a server-observed successful request', () => {
  const before = snapshot(3, 2, 2);
  verifyIssuerTraffic(before, before, { attempted: 0, forwarded: 0, issuer: 0 });
  verifyIssuerTraffic(before, snapshot(4, 2, 2), { attempted: 1, forwarded: 0, issuer: 0 });
  verifyIssuerTraffic(before, snapshot(4, 3, 3), { attempted: 1, forwarded: 1, issuer: 1 });
  for (const invalid of [snapshot(3, 2, 2), snapshot(4, 3, 3), snapshot(5, 2, 2), snapshot(4, 2, 1),
    { ...snapshot(4, 2, 2), issuer: { activate: 2, tickets: 2 } }]) {
    assert.throws(() => verifyIssuerTraffic(before, invalid, { attempted: 1, forwarded: 0, issuer: 0 }));
  }
});

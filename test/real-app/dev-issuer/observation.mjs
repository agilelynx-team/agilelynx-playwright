import assert from 'node:assert/strict';

export const issuerRoutes = {
  activate: 'POST /v1/devices/activate',
  tickets: 'POST /v1/tickets',
};

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

export function observeIssuerState(state, { now = Math.floor(Date.now() / 1000), ttl }) {
  assert(state?.fixture_version === 'dev-issuer-http-v1' && state.ready === true, 'expected a ready dev issuer');
  assert(state.clock_mode === 'wall' && Number.isSafeInteger(state.now) && Math.abs(state.now - now) <= 2,
    'dev issuer must report current wall time');
  assert(Number.isInteger(ttl) && ttl >= 2 && ttl <= 300 && state.ticket_ttl_seconds === ttl,
    'unexpected dev issuer ticket lifetime');
  assert(state.tickets_fault === 'off' || state.tickets_fault === 'unavailable', 'unexpected renewal fault state');
  assert(state.requests && typeof state.requests === 'object' && !Array.isArray(state.requests) &&
    Object.values(state.requests).every(isCount), 'invalid dev issuer request counters');
  return {
    now: state.now,
    ticketsFault: state.tickets_fault,
    renewalGateEntered: state.gate?.at === 'response' && state.gate.path === '/v1/tickets' && state.gate.entered === true,
    requests: Object.fromEntries(Object.entries(issuerRoutes).map(([name, route]) => [name, state.requests[route] ?? 0])),
  };
}

export function verifyIssuerTraffic(before, after, expected) {
  function delta(operation) {
    const prior = before.relay[operation];
    const current = after.relay[operation];
    const counts = [prior.attempted, prior.forwarded, current.attempted, current.forwarded,
      before.issuer[operation], after.issuer[operation]];
    assert(counts.every(isCount), 'invalid relay or issuer counters');
    return {
      attempted: current.attempted - prior.attempted,
      forwarded: current.forwarded - prior.forwarded,
      issuer: after.issuer[operation] - before.issuer[operation],
    };
  }

  assert.deepEqual(delta('activate'), { attempted: 0, forwarded: 0, issuer: 0 },
    'renewal observation included unexpected activation traffic');
  assert.deepEqual(delta('tickets'), expected, 'renewal traffic differs from relay and issuer observations');
}

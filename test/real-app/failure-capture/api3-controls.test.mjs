import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBoundary } from './api3-controls.mjs';

const input = {
  mode: 'context-changed',
  entries: [
    { type: 'api3-send', host: 'original', route: 'profiles/:id/start', method: 'POST', scoped: true },
    { type: 'api3-send', host: 'replacement', route: 'context', method: 'GET' },
    { type: 'case' },
    { type: 'start', hasUsage: true, status: 200 },
    { type: 'reporter', elapsed: 1 },
  ],
  report: { stats: { expected: 0, unexpected: 1, flaky: 0 } },
  resultText: 'M3 original authority-change sentinel',
  persisted: { runs: [{}], usages: [{}], stages: [] },
  replacement: true,
};
const reply = { type: 'api3-response', host: 'replacement', route: 'context', method: 'GET' };

test('cross-host context control requires a successful read of the distinct real identity', () => {
  for (const evidence of [[], [{ ...reply, status: 401 }], [{ ...reply, status: 200, identityMatched: false }]]) {
    assert.throws(() => checkBoundary({ ...input, entries: [...input.entries, ...evidence] }),
      /never successfully read/);
  }
  const contextRead = { ...reply, status: 200, identityMatched: true };
  assert.equal(checkBoundary({ ...input, entries: [...input.entries, contextRead] }).replacementDiscoveryReads, 1);
});

test('one extra outgoing Stage or replacement start fails even when nothing persisted', () => {
  const ready = [...input.entries, { ...reply, status: 200, identityMatched: true }];
  assert.throws(() => checkBoundary({ ...input, entries: [...ready, {
    type: 'api3-send', host: 'replacement', route: 'profiles/:id/start', method: 'POST', scoped: true,
  }] }), /cross-host operation/);
  assert.throws(() => checkBoundary({ ...input, entries: [...ready, {
    type: 'api3-send', host: 'original', route: 'runs/:id/failure-capture/stages/:id', method: 'PUT', scoped: true,
  }] }), { name: 'AssertionError' });
});

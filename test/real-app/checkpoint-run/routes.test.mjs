import assert from 'node:assert/strict';
import test from 'node:test';
import { appRoute } from './routes.mjs';

test('legacy, foreign and team starts are recorded as unexpected by the scoped observer', () => {
  for (const prefix of ['/api/v1', '/api/v1/workspaces/another', '/api/v1/workspaces/ours/groups/group']) {
    assert.equal(appRoute(prefix + '/profiles/id/start', 'ours').unexpected, true);
    assert.equal(appRoute(prefix + '/runs', 'ours').unexpected, true);
  }
  assert.deepEqual(appRoute('/api/v1/workspaces/ours/profiles/id/start', 'ours'), {
    path: '/profiles/id/start', unexpected: false, resource: '/profiles/id/start',
  });
});

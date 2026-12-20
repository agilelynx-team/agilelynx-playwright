import { describe, expect, it } from 'vitest';
import { AgilelynxError } from '../../src/errors.js';
import { fallbackEligible } from '../../src/session.js';

const err = (code: string) => new AgilelynxError(code, 'm', 'h');

describe("fallback: 'playwright' eligibility (package spec §3.4)", () => {
  it('no usable app or kernel falls back, including a platform without a default app data dir', () => {
    for (const c of ['app_not_running', 'kernel_missing', 'unsupported_platform']) expect(fallbackEligible(err(c)), c).toBe(true);
  });
  it('an app that does not answer, ticket and Profile errors never fall back', () => {
    for (const c of [
      'app_timeout', 'ticket_unavailable', 'profile_busy', 'unauthorized', 'app_too_old',
      'internal', 'env_spec_invalid', 'keychain_timeout',
      'concurrency_limit_reached', 'feature_requires_upgrade',
      'team_subscription_required', 'team_lease_quota_exceeded', 'team_storage_quota_exceeded',
    ]) {
      expect(fallbackEligible(err(c)), c).toBe(false);
    }
    expect(fallbackEligible(new Error('x'))).toBe(false);
  });
});

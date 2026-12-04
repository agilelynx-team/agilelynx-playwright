import { expect, it } from 'vitest';
import { liveCaptureDeadline } from '../../src/live-capture.js';

it('uses the proven current Playwright slot, translated to the package monotonic clock', () => {
  expect(liveCaptureDeadline({ _deadline: () => ({ deadline: 29_000, timeout: 30_000 }) }, () => 10_000, 2_000)).toBe(16_000);
});

it('skips storage reads when there is no proven slot or cleanup reserve', () => {
  const clock = () => 10_000;
  for (const value of [undefined, NaN, 2_147_483_647, 14_999]) {
    expect(liveCaptureDeadline({ _deadline: () => ({ deadline: value, timeout: 30_000 }) }, clock, 2_000)).toBeUndefined();
  }
  expect(liveCaptureDeadline({}, clock, 2_000)).toBeUndefined();
});

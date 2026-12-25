import { describe, expect, it } from 'vitest';
import { effectiveStatus } from './dashboard.js';

const now = new Date('2026-12-27T00:00:00.000Z');

describe('shop access status', () => {
  it('expires trials and paid subscriptions at their respective end dates', () => {
    expect(
      effectiveStatus(
        { status: 'trial', trialEndsAt: new Date(now.getTime() - 1), accessEndsAt: null },
        now,
      ),
    ).toBe('expired');
    expect(
      effectiveStatus(
        { status: 'active', trialEndsAt: now, accessEndsAt: new Date(now.getTime() - 1) },
        now,
      ),
    ).toBe('expired');
  });

  it('keeps legacy active shops without a subscription end date active', () => {
    expect(effectiveStatus({ status: 'active', trialEndsAt: now, accessEndsAt: null }, now)).toBe(
      'active',
    );
  });
});

import { describe, expect, it } from 'vitest';
import { challengeSecondsLeft, formatDuration, startChallengeClock } from './challengeClock';

describe('email challenge clock', () => {
  it('uses backend expiry and cooldown values as deadlines', () => {
    const clock = startChallengeClock(
      { challengeId: 'challenge-test', expiresInSeconds: 300, resendAfterSeconds: 30 },
      1000,
    );
    expect(clock.expiresAt).toBe(301000);
    expect(clock.resendAt).toBe(31000);
    expect(challengeSecondsLeft(clock.expiresAt, 1000)).toBe(300);
    expect(challengeSecondsLeft(clock.resendAt, 1000)).toBe(30);
    expect(challengeSecondsLeft(clock.resendAt, 31000)).toBe(0);
  });

  it('formats short and multi-minute durations for display', () => {
    expect(formatDuration(59)).toBe('59s');
    expect(formatDuration(60)).toBe('1:00');
    expect(formatDuration(241)).toBe('4:01');
  });
});

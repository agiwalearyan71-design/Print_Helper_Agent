import type { LoginChallenge } from '../../services/adminApi';

export type ActiveChallenge = LoginChallenge & {
  expiresAt: number;
  resendAt: number;
};

export function startChallengeClock(
  challenge: LoginChallenge,
  now = performance.now(),
): ActiveChallenge {
  return {
    ...challenge,
    expiresAt: now + challenge.expiresInSeconds * 1000,
    resendAt: now + challenge.resendAfterSeconds * 1000,
  };
}

export function challengeSecondsLeft(deadline: number, now = performance.now()) {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return minutes > 0 ? `${minutes}:${String(remainder).padStart(2, '0')}` : `${remainder}s`;
}

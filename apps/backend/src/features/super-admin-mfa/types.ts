export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_ALLOWED_DRIFT_STEPS = 1;
export const TOTP_SECRET_BYTES = 20; // 160-bit RFC 4226/6238 recommended minimum

export const MFA_CHALLENGE_TTL_MS = 5 * 60_000;
export const MFA_ENROLLMENT_TTL_MS = 10 * 60_000;
export const MFA_MAX_CHALLENGE_ATTEMPTS = 5;
export const MFA_REAUTH_WINDOW_MS = 5 * 60_000;
export const MFA_RATE_LIMIT_WINDOW_MS = 15 * 60_000;
export const MFA_MAX_VERIFY_ATTEMPTS_PER_WINDOW = 10;

export const RECOVERY_CODE_COUNT = 10;
export const RECOVERY_CODE_PATTERN = /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/;
export const TOTP_CODE_PATTERN = /^\d{6}$/;
export const CHALLENGE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export class MfaError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MfaError';
  }
}

export type MfaAuditAction =
  | 'mfa_enrollment_started'
  | 'mfa_enrolled'
  | 'mfa_verified'
  | 'mfa_failed'
  | 'mfa_replay_blocked'
  | 'mfa_recovery_code_used'
  | 'mfa_recovery_codes_regenerated'
  | 'mfa_authenticator_replaced'
  | 'mfa_disabled'
  | 'mfa_disable_denied'
  | 'mfa_challenge_created'
  | 'mfa_challenge_expired'
  | 'mfa_reauthenticated';

export type MfaAuditEvent = {
  userId: string;
  action: MfaAuditAction;
  ip: string;
  at: Date;
  metadata?: Record<string, string | number | boolean>;
};

export type MfaEnrollmentRecord = {
  userId: string;
  enrolled: boolean;
  encryptedSecret: string | null;
  pendingEncryptedSecret: string | null;
  pendingExpiresAt: Date | null;
  lastAcceptedTimeStep: number | null;
  enrolledAt: Date | null;
  updatedAt: Date;
};

export type RecoveryCodeRecord = {
  id: string;
  userId: string;
  codeHash: string;
  consumedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export type MfaLoginChallengeRecord = {
  id: string;
  userId: string;
  challengeHash: string;
  attempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
  createdAt: Date;
};

export type MfaKeyRing = {
  activeVersion: string;
  keys: ReadonlyMap<string, Buffer>;
};

export interface SuperAdminMfaRepository {
  getEnrollment(userId: string): Promise<MfaEnrollmentRecord | null>;
  savePendingSecret(input: {
    userId: string;
    pendingEncryptedSecret: string;
    pendingExpiresAt: Date;
    now: Date;
  }): Promise<MfaEnrollmentRecord>;
  /**
   * Atomically activates the pending secret, sets enrolled=true, records initial timeStep,
   * replaces all recovery codes, and clears pending secret.
   */
  activateEnrollment(input: {
    userId: string;
    encryptedSecret: string;
    timeStep: number;
    recoveryCodeHashes: string[];
    isReplacement: boolean;
    now: Date;
  }): Promise<MfaEnrollmentRecord>;
  /**
   * Atomically advances lastAcceptedTimeStep only if `timeStep > current`.
   * Returns false on replay or concurrent consumption of the same/older step.
   */
  atomicAdvanceTimeStep(input: {
    userId: string;
    timeStep: number;
    now: Date;
  }): Promise<boolean>;
  /**
   * Atomically replaces all recovery codes for a user (revoking all old codes).
   */
  replaceRecoveryCodes(input: {
    userId: string;
    codeHashes: string[];
    now: Date;
  }): Promise<void>;
  /**
   * Atomically consumes a matching unconsumed, unrevoked recovery code.
   */
  atomicConsumeRecoveryCode(input: {
    userId: string;
    codeHash: string;
    now: Date;
  }): Promise<boolean>;
  countActiveRecoveryCodes(userId: string): Promise<number>;
  disableEnrollment(userId: string, now: Date): Promise<void>;

  createChallenge(input: {
    userId: string;
    challengeHash: string;
    expiresAt: Date;
    now: Date;
  }): Promise<MfaLoginChallengeRecord>;
  getChallengeByHash(challengeHash: string): Promise<MfaLoginChallengeRecord | null>;
  incrementChallengeAttempt(input: {
    challengeId: string;
    maxAttempts: number;
    now: Date;
  }): Promise<number>;
  invalidateChallenge(challengeId: string, now: Date): Promise<void>;
  atomicConsumeChallenge(challengeId: string, now: Date): Promise<boolean>;

  consumeRateLimit(input: {
    key: string;
    maxAttempts: number;
    windowMs: number;
    now: Date;
  }): Promise<boolean>;
  appendAudit(event: MfaAuditEvent): Promise<void>;
}

const SENSITIVE_KEY_PATTERN =
  /(secret|password|passwd|token|otp|code|recovery|challenge|cookie|authorization|key)/i;

/**
 * Redacts any sensitive authentication fields before logging or auditing.
 */
export function redactMfaSecrets(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      out[k] = redactMfaSecrets(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

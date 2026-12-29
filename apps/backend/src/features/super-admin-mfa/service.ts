import { randomUUID } from 'node:crypto';
import {
  CHALLENGE_TOKEN_PATTERN,
  MFA_CHALLENGE_TTL_MS,
  MFA_ENROLLMENT_TTL_MS,
  MFA_MAX_CHALLENGE_ATTEMPTS,
  MFA_MAX_VERIFY_ATTEMPTS_PER_WINDOW,
  MFA_RATE_LIMIT_WINDOW_MS,
  MFA_REAUTH_WINDOW_MS,
  MfaError,
  RECOVERY_CODE_PATTERN,
  TOTP_CODE_PATTERN,
  type MfaAuditEvent,
  type MfaEnrollmentRecord,
  type MfaKeyRing,
  type MfaLoginChallengeRecord,
  type RecoveryCodeRecord,
  type SuperAdminMfaRepository,
} from './types.js';
import {
  buildOtpAuthUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateChallengeToken,
  generateRecoveryCodes,
  generateTotpSecret,
  hashChallengeToken,
  hashRecoveryCode,
  verifyTotpCode,
} from './crypto.js';

export type SuperAdminMfaServiceDeps = {
  repo: SuperAdminMfaRepository;
  keyRing: MfaKeyRing;
  recoveryCodePepper: string;
  issuer?: string;
};
export type SuperAdminMfaService = ReturnType<typeof createSuperAdminMfaService>;

export function assertRecentReauth(reauthenticatedAt: Date | null | undefined, now = new Date()): void {
  const age = reauthenticatedAt ? now.getTime() - reauthenticatedAt.getTime() : Number.POSITIVE_INFINITY;
  if (age < 0 || age > MFA_REAUTH_WINDOW_MS) {
    throw new MfaError(
      403,
      'REAUTH_REQUIRED',
      'Recent reauthentication is required to modify MFA settings.',
    );
  }
}

export function createSuperAdminMfaService(deps: SuperAdminMfaServiceDeps) {
  if (!deps.recoveryCodePepper || deps.recoveryCodePepper.length < 16) {
    throw new MfaError(503, 'MFA_CONFIG_INVALID', 'Recovery code pepper must be at least 16 characters.');
  }

  async function enforceRateLimit(key: string, now: Date) {
    const allowed = await deps.repo.consumeRateLimit({
      key,
      maxAttempts: MFA_MAX_VERIFY_ATTEMPTS_PER_WINDOW,
      windowMs: MFA_RATE_LIMIT_WINDOW_MS,
      now,
    });
    if (!allowed) {
      throw new MfaError(429, 'MFA_RATE_LIMITED', 'Too many verification attempts. Try again later.');
    }
  }

  return {
    /**
     * Begins TOTP enrollment or authenticator replacement.
     * Requires either:
     * - `authorizedByBootstrap: true` (trusted out-of-band bootstrap for first enrollment only), OR
     * - `reauthenticatedAt` within MFA_REAUTH_WINDOW_MS (for replacing an existing authenticator).
     * This prevents an attacker with only a stolen password from silently enrolling their own device.
     */
    async beginEnrollment(
      input: {
        userId: string;
        accountName: string;
        ip: string;
        reauthenticatedAt?: Date | null;
        authorizedByBootstrap?: boolean;
      },
      now = new Date(),
    ) {
      const existing = await deps.repo.getEnrollment(input.userId);
      if (existing?.enrolled) {
        assertRecentReauth(input.reauthenticatedAt, now);
      } else if (!input.authorizedByBootstrap) {
        throw new MfaError(
          403,
          'MFA_BOOTSTRAP_REQUIRED',
          'Initial Super Admin MFA enrollment requires a trusted bootstrap authorization.',
        );
      }

      const secret = generateTotpSecret();
      const pendingEncryptedSecret = encryptTotpSecret(secret, input.userId, deps.keyRing);
      const pendingExpiresAt = new Date(now.getTime() + MFA_ENROLLMENT_TTL_MS);

      await deps.repo.savePendingSecret({
        userId: input.userId,
        pendingEncryptedSecret,
        pendingExpiresAt,
        now,
      });
      await deps.repo.appendAudit({
        userId: input.userId,
        action: 'mfa_enrollment_started',
        ip: input.ip.slice(0, 100),
        at: now,
        metadata: { isReplacement: Boolean(existing?.enrolled) },
      });

      return {
        secret,
        otpauthUri: buildOtpAuthUri({
          secret,
          accountName: input.accountName,
          issuer: deps.issuer,
        }),
        expiresAt: pendingExpiresAt,
      };
    },

    /**
     * Confirms TOTP enrollment (or replacement) with a live 6-digit code.
     * Generates and returns one-time plaintext recovery codes; stores ONLY hashes.
     */
    async confirmEnrollment(
      input: { userId: string; code: string; ip: string },
      now = new Date(),
    ) {
      await enforceRateLimit(`mfa-enroll:${input.userId}`, now);
      if (!TOTP_CODE_PATTERN.test(input.code)) {
        throw new MfaError(400, 'INVALID_TOTP_FORMAT', 'Enter a valid 6-digit authenticator code.');
      }
      const record = await deps.repo.getEnrollment(input.userId);
      if (
        !record?.pendingEncryptedSecret ||
        !record.pendingExpiresAt ||
        record.pendingExpiresAt <= now
      ) {
        throw new MfaError(
          409,
          'MFA_ENROLLMENT_EXPIRED',
          'Enrollment session expired. Start enrollment again.',
        );
      }

      const { secret } = decryptTotpSecret(record.pendingEncryptedSecret, input.userId, deps.keyRing);
      const verification = verifyTotpCode({ secretBase32: secret, code: input.code, now });
      if (!verification.valid) {
        await deps.repo.appendAudit({
          userId: input.userId,
          action: 'mfa_failed',
          ip: input.ip.slice(0, 100),
          at: now,
          metadata: { stage: 'enrollment_confirm' },
        });
        throw new MfaError(401, 'INVALID_TOTP_CODE', 'The authenticator code is incorrect.');
      }

      const recoveryCodes = generateRecoveryCodes();
      const recoveryCodeHashes = recoveryCodes.map((c) =>
        hashRecoveryCode(input.userId, c, deps.recoveryCodePepper),
      );
      const isReplacement = Boolean(record.enrolled);

      await deps.repo.activateEnrollment({
        userId: input.userId,
        encryptedSecret: record.pendingEncryptedSecret,
        timeStep: verification.timeStep,
        recoveryCodeHashes,
        isReplacement,
        now,
      });
      await deps.repo.appendAudit({
        userId: input.userId,
        action: isReplacement ? 'mfa_authenticator_replaced' : 'mfa_enrolled',
        ip: input.ip.slice(0, 100),
        at: now,
        metadata: { recoveryCodesIssued: recoveryCodes.length },
      });

      return {
        enrolled: true as const,
        isReplacement,
        recoveryCodes,
      };
    },

    /**
     * Creates a short-lived pre-authentication MFA challenge after password verification.
     * NEVER creates a full Super Admin session.
     */
    async createLoginChallenge(
      input: { userId: string; role: string; ip: string },
      now = new Date(),
    ) {
      if (input.role !== 'super_admin') {
        throw new MfaError(403, 'FORBIDDEN', 'TOTP MFA challenges are for Super Admin accounts only.');
      }
      const enrollment = await deps.repo.getEnrollment(input.userId);
      if (!enrollment?.enrolled || !enrollment.encryptedSecret) {
        throw new MfaError(
          403,
          'MFA_NOT_ENROLLED',
          'Super Admin MFA enrollment must be completed before sign-in.',
        );
      }
      const challengeToken = generateChallengeToken();
      const challengeHash = hashChallengeToken(challengeToken);
      const expiresAt = new Date(now.getTime() + MFA_CHALLENGE_TTL_MS);

      await deps.repo.createChallenge({
        userId: input.userId,
        challengeHash,
        expiresAt,
        now,
      });
      await deps.repo.appendAudit({
        userId: input.userId,
        action: 'mfa_challenge_created',
        ip: input.ip.slice(0, 100),
        at: now,
      });

      return {
        challengeToken,
        expiresAt,
        expiresInSeconds: Math.floor(MFA_CHALLENGE_TTL_MS / 1000),
      };
    },

    /**
     * Verifies a Super Admin MFA login challenge with a 6-digit TOTP code.
     * Enforces expiry, attempt bounds, rate limit, atomic replay prevention, and atomic challenge consumption.
     */
    async verifyChallengeWithTotp(
      input: { challengeToken: string; code: string; ip: string },
      now = new Date(),
    ): Promise<{ verified: true; userId: string; method: 'totp' }> {
      if (!CHALLENGE_TOKEN_PATTERN.test(input.challengeToken)) {
        throw new MfaError(401, 'CHALLENGE_INVALID', 'MFA challenge is invalid or expired.');
      }
      if (!TOTP_CODE_PATTERN.test(input.code)) {
        throw new MfaError(400, 'INVALID_TOTP_FORMAT', 'Enter a valid 6-digit authenticator code.');
      }

      const challengeHash = hashChallengeToken(input.challengeToken);
      const challenge = await deps.repo.getChallengeByHash(challengeHash);
      if (!challenge || challenge.consumedAt || challenge.invalidatedAt) {
        throw new MfaError(401, 'CHALLENGE_INVALID', 'MFA challenge is no longer active.');
      }
      if (challenge.expiresAt <= now) {
        await deps.repo.invalidateChallenge(challenge.id, now);
        await deps.repo.appendAudit({
          userId: challenge.userId,
          action: 'mfa_challenge_expired',
          ip: input.ip.slice(0, 100),
          at: now,
        });
        throw new MfaError(401, 'CHALLENGE_EXPIRED', 'MFA challenge expired. Sign in again.');
      }
      if (challenge.attempts >= MFA_MAX_CHALLENGE_ATTEMPTS) {
        throw new MfaError(429, 'CHALLENGE_LOCKED', 'Too many failed MFA attempts. Sign in again.');
      }

      await enforceRateLimit(`mfa-verify:${challenge.userId}`, now);
      await enforceRateLimit(`mfa-verify-ip:${input.ip}`, now);

      const enrollment = await deps.repo.getEnrollment(challenge.userId);
      if (!enrollment?.enrolled || !enrollment.encryptedSecret) {
        await deps.repo.invalidateChallenge(challenge.id, now);
        throw new MfaError(403, 'MFA_NOT_ENROLLED', 'MFA is not active for this account.');
      }

      const { secret } = decryptTotpSecret(enrollment.encryptedSecret, challenge.userId, deps.keyRing);
      const result = verifyTotpCode({ secretBase32: secret, code: input.code, now });
      if (!result.valid) {
        const attempts = await deps.repo.incrementChallengeAttempt({
          challengeId: challenge.id,
          maxAttempts: MFA_MAX_CHALLENGE_ATTEMPTS,
          now,
        });
        await deps.repo.appendAudit({
          userId: challenge.userId,
          action: 'mfa_failed',
          ip: input.ip.slice(0, 100),
          at: now,
          metadata: { method: 'totp', attempts },
        });
        if (attempts >= MFA_MAX_CHALLENGE_ATTEMPTS) {
          throw new MfaError(429, 'CHALLENGE_LOCKED', 'Too many failed MFA attempts. Sign in again.');
        }
        throw new MfaError(401, 'INVALID_TOTP_CODE', 'The authenticator code is incorrect.');
      }

      // Atomic replay guard: strictly monotonic timeStep
      const advanced = await deps.repo.atomicAdvanceTimeStep({
        userId: challenge.userId,
        timeStep: result.timeStep,
        now,
      });
      if (!advanced) {
        await deps.repo.appendAudit({
          userId: challenge.userId,
          action: 'mfa_replay_blocked',
          ip: input.ip.slice(0, 100),
          at: now,
        });
        throw new MfaError(
          401,
          'TOTP_REPLAYED',
          'This code was already used. Wait for the next 30-second code.',
        );
      }

      const consumed = await deps.repo.atomicConsumeChallenge(challenge.id, now);
      if (!consumed) {
        throw new MfaError(401, 'CHALLENGE_INVALID', 'MFA challenge was already consumed.');
      }

      await deps.repo.appendAudit({
        userId: challenge.userId,
        action: 'mfa_verified',
        ip: input.ip.slice(0, 100),
        at: now,
        metadata: { method: 'totp' },
      });

      return { verified: true, userId: challenge.userId, method: 'totp' };
    },

    /**
     * Verifies a Super Admin MFA login challenge using a one-time hashed recovery code.
     */
    async verifyChallengeWithRecoveryCode(
      input: { challengeToken: string; recoveryCode: string; ip: string },
      now = new Date(),
    ): Promise<{ verified: true; userId: string; method: 'recovery_code'; remainingCodes: number }> {
      if (!CHALLENGE_TOKEN_PATTERN.test(input.challengeToken)) {
        throw new MfaError(401, 'CHALLENGE_INVALID', 'MFA challenge is invalid or expired.');
      }
      const normalized = input.recoveryCode.trim().toUpperCase();
      if (!RECOVERY_CODE_PATTERN.test(normalized)) {
        throw new MfaError(400, 'INVALID_RECOVERY_CODE_FORMAT', 'Enter a valid recovery code.');
      }

      const challengeHash = hashChallengeToken(input.challengeToken);
      const challenge = await deps.repo.getChallengeByHash(challengeHash);
      if (!challenge || challenge.consumedAt || challenge.invalidatedAt) {
        throw new MfaError(401, 'CHALLENGE_INVALID', 'MFA challenge is no longer active.');
      }
      if (challenge.expiresAt <= now) {
        await deps.repo.invalidateChallenge(challenge.id, now);
        await deps.repo.appendAudit({
          userId: challenge.userId,
          action: 'mfa_challenge_expired',
          ip: input.ip.slice(0, 100),
          at: now,
        });
        throw new MfaError(401, 'CHALLENGE_EXPIRED', 'MFA challenge expired. Sign in again.');
      }
      if (challenge.attempts >= MFA_MAX_CHALLENGE_ATTEMPTS) {
        throw new MfaError(429, 'CHALLENGE_LOCKED', 'Too many failed MFA attempts. Sign in again.');
      }

      await enforceRateLimit(`mfa-recovery:${challenge.userId}`, now);
      await enforceRateLimit(`mfa-verify-ip:${input.ip}`, now);

      const codeHash = hashRecoveryCode(challenge.userId, normalized, deps.recoveryCodePepper);
      const ok = await deps.repo.atomicConsumeRecoveryCode({
        userId: challenge.userId,
        codeHash,
        now,
      });
      if (!ok) {
        const attempts = await deps.repo.incrementChallengeAttempt({
          challengeId: challenge.id,
          maxAttempts: MFA_MAX_CHALLENGE_ATTEMPTS,
          now,
        });
        await deps.repo.appendAudit({
          userId: challenge.userId,
          action: 'mfa_failed',
          ip: input.ip.slice(0, 100),
          at: now,
          metadata: { method: 'recovery_code', attempts },
        });
        throw new MfaError(401, 'INVALID_RECOVERY_CODE', 'Recovery code is invalid or already used.');
      }

      const consumed = await deps.repo.atomicConsumeChallenge(challenge.id, now);
      if (!consumed) {
        throw new MfaError(401, 'CHALLENGE_INVALID', 'MFA challenge was already consumed.');
      }

      const remainingCodes = await deps.repo.countActiveRecoveryCodes(challenge.userId);
      await deps.repo.appendAudit({
        userId: challenge.userId,
        action: 'mfa_recovery_code_used',
        ip: input.ip.slice(0, 100),
        at: now,
        metadata: { remainingCodes },
      });

      return {
        verified: true,
        userId: challenge.userId,
        method: 'recovery_code',
        remainingCodes,
      };
    },

    async regenerateRecoveryCodes(
      input: { userId: string; reauthenticatedAt: Date | null; ip: string },
      now = new Date(),
    ) {
      assertRecentReauth(input.reauthenticatedAt, now);
      const enrollment = await deps.repo.getEnrollment(input.userId);
      if (!enrollment?.enrolled) {
        throw new MfaError(409, 'MFA_NOT_ENROLLED', 'MFA must be enrolled before regenerating codes.');
      }
      const recoveryCodes = generateRecoveryCodes();
      const codeHashes = recoveryCodes.map((c) =>
        hashRecoveryCode(input.userId, c, deps.recoveryCodePepper),
      );
      await deps.repo.replaceRecoveryCodes({ userId: input.userId, codeHashes, now });
      await deps.repo.appendAudit({
        userId: input.userId,
        action: 'mfa_recovery_codes_regenerated',
        ip: input.ip.slice(0, 100),
        at: now,
        metadata: { count: recoveryCodes.length },
      });
      return { recoveryCodes };
    },

    async disableMfa(
      input: { userId: string; reauthenticatedAt: Date | null; ip: string },
      now = new Date(),
    ) {
      try {
        assertRecentReauth(input.reauthenticatedAt, now);
      } catch (err) {
        await deps.repo.appendAudit({
          userId: input.userId,
          action: 'mfa_disable_denied',
          ip: input.ip.slice(0, 100),
          at: now,
        });
        throw err;
      }
      await deps.repo.disableEnrollment(input.userId, now);
      await deps.repo.appendAudit({
        userId: input.userId,
        action: 'mfa_disabled',
        ip: input.ip.slice(0, 100),
        at: now,
      });
      return { enrolled: false as const };
    },
  };
}

/**
 * In-memory repository for unit and concurrency contract tests only.
 * NOT for production use.
 */
export function createInMemoryMfaRepository(): SuperAdminMfaRepository & {
  getAuditEvents(): MfaAuditEvent[];
  getRecoveryRecords(userId: string): RecoveryCodeRecord[];
} {
  const enrollments = new Map<string, MfaEnrollmentRecord>();
  const recoveryCodes = new Map<string, RecoveryCodeRecord[]>();
  const challenges = new Map<string, MfaLoginChallengeRecord>();
  const rateLimits = new Map<string, { count: number; expiresAt: number }>();
  const audits: MfaAuditEvent[] = [];

  return {
    async getEnrollment(userId) {
      const rec = enrollments.get(userId);
      return rec ? { ...rec } : null;
    },
    async savePendingSecret({ userId, pendingEncryptedSecret, pendingExpiresAt, now }) {
      const prev = enrollments.get(userId);
      const next: MfaEnrollmentRecord = {
        userId,
        enrolled: prev?.enrolled ?? false,
        encryptedSecret: prev?.encryptedSecret ?? null,
        pendingEncryptedSecret,
        pendingExpiresAt,
        lastAcceptedTimeStep: prev?.lastAcceptedTimeStep ?? null,
        enrolledAt: prev?.enrolledAt ?? null,
        updatedAt: now,
      };
      enrollments.set(userId, next);
      return { ...next };
    },
    async activateEnrollment({ userId, encryptedSecret, timeStep, recoveryCodeHashes, now }) {
      const next: MfaEnrollmentRecord = {
        userId,
        enrolled: true,
        encryptedSecret,
        pendingEncryptedSecret: null,
        pendingExpiresAt: null,
        lastAcceptedTimeStep: timeStep,
        enrolledAt: now,
        updatedAt: now,
      };
      enrollments.set(userId, next);
      recoveryCodes.set(
        userId,
        recoveryCodeHashes.map((codeHash) => ({
          id: randomUUID(),
          userId,
          codeHash,
          consumedAt: null,
          revokedAt: null,
          createdAt: now,
        })),
      );
      return { ...next };
    },
    async atomicAdvanceTimeStep({ userId, timeStep, now }) {
      const rec = enrollments.get(userId);
      if (!rec || !rec.enrolled) return false;
      if (rec.lastAcceptedTimeStep !== null && timeStep <= rec.lastAcceptedTimeStep) {
        return false;
      }
      rec.lastAcceptedTimeStep = timeStep;
      rec.updatedAt = now;
      return true;
    },
    async replaceRecoveryCodes({ userId, codeHashes, now }) {
      const old = recoveryCodes.get(userId) ?? [];
      for (const c of old) {
        if (!c.revokedAt) c.revokedAt = now;
      }
      const fresh: RecoveryCodeRecord[] = codeHashes.map((codeHash) => ({
        id: randomUUID(),
        userId,
        codeHash,
        consumedAt: null,
        revokedAt: null,
        createdAt: now,
      }));
      recoveryCodes.set(userId, [...old, ...fresh]);
    },
    async atomicConsumeRecoveryCode({ userId, codeHash, now }) {
      const list = recoveryCodes.get(userId) ?? [];
      const match = list.find((c) => c.codeHash === codeHash && !c.consumedAt && !c.revokedAt);
      if (!match) return false;
      match.consumedAt = now;
      return true;
    },
    async countActiveRecoveryCodes(userId) {
      return (recoveryCodes.get(userId) ?? []).filter((c) => !c.consumedAt && !c.revokedAt).length;
    },
    async disableEnrollment(userId, now) {
      enrollments.set(userId, {
        userId,
        enrolled: false,
        encryptedSecret: null,
        pendingEncryptedSecret: null,
        pendingExpiresAt: null,
        lastAcceptedTimeStep: null,
        enrolledAt: null,
        updatedAt: now,
      });
      for (const c of recoveryCodes.get(userId) ?? []) {
        if (!c.revokedAt) c.revokedAt = now;
      }
    },
    async createChallenge({ userId, challengeHash, expiresAt, now }) {
      for (const existing of challenges.values()) {
        if (existing.userId === userId && !existing.consumedAt && !existing.invalidatedAt) {
          existing.invalidatedAt = now;
        }
      }
      const rec: MfaLoginChallengeRecord = {
        id: randomUUID(),
        userId,
        challengeHash,
        attempts: 0,
        expiresAt,
        consumedAt: null,
        invalidatedAt: null,
        createdAt: now,
      };
      challenges.set(rec.id, rec);
      return { ...rec };
    },
    async getChallengeByHash(challengeHash) {
      for (const rec of challenges.values()) {
        if (rec.challengeHash === challengeHash) return { ...rec };
      }
      return null;
    },
    async incrementChallengeAttempt({ challengeId, maxAttempts, now }) {
      const rec = challenges.get(challengeId);
      if (!rec) return maxAttempts;
      rec.attempts += 1;
      if (rec.attempts >= maxAttempts) rec.invalidatedAt = now;
      return rec.attempts;
    },
    async invalidateChallenge(challengeId, now) {
      const rec = challenges.get(challengeId);
      if (rec && !rec.invalidatedAt) rec.invalidatedAt = now;
    },
    async atomicConsumeChallenge(challengeId, now) {
      const rec = challenges.get(challengeId);
      if (!rec || rec.consumedAt || rec.invalidatedAt || rec.expiresAt <= now) return false;
      rec.consumedAt = now;
      return true;
    },
    async consumeRateLimit({ key, maxAttempts, windowMs, now }) {
      const cur = rateLimits.get(key);
      const t = now.getTime();
      if (!cur || cur.expiresAt <= t) {
        rateLimits.set(key, { count: 1, expiresAt: t + windowMs });
        return 1 <= maxAttempts;
      }
      cur.count += 1;
      return cur.count <= maxAttempts;
    },
    async appendAudit(event) {
      audits.push({ ...event });
    },
    getAuditEvents() {
      return audits.map((e) => ({ ...e }));
    },
    getRecoveryRecords(userId) {
      return (recoveryCodes.get(userId) ?? []).map((r) => ({ ...r }));
    },
  };
}

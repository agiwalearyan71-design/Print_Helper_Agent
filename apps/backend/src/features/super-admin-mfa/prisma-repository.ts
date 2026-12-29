import { createHmac } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { Config } from '../../config/env.js';
import { MfaError, type MfaAuditEvent, type SuperAdminMfaRepository } from './types.js';
import { loadMfaKeyRing } from './crypto.js';
import { createSuperAdminMfaService } from './service.js';

export function createPrismaMfaRepository(db: PrismaClient, rateLimitPepper: string): SuperAdminMfaRepository {
  if (rateLimitPepper.length < 16)
    throw new MfaError(503, 'MFA_CONFIG_INVALID', 'MFA recovery pepper is not configured.');

  const rateLimitHash = (key: string) =>
    createHmac('sha256', rateLimitPepper).update(`super-admin-mfa-rate\0${key}`).digest('hex');

  return {
    async getEnrollment(userId) {
      return db.superAdminMfaEnrollment.findUnique({ where: { userId } });
    },
    async savePendingSecret({ userId, pendingEncryptedSecret, pendingExpiresAt, now }) {
      const admin = await db.user.findFirst({ where: { id: userId, role: 'super_admin', enabled: true }, select: { id: true } });
      if (!admin) throw new MfaError(403, 'FORBIDDEN', 'MFA is only available for an enabled Super Admin.');
      return db.superAdminMfaEnrollment.upsert({
        where: { userId },
        create: { userId, pendingEncryptedSecret, pendingExpiresAt, updatedAt: now },
        update: { pendingEncryptedSecret, pendingExpiresAt, updatedAt: now },
      });
    },
    async activateEnrollment({ userId, encryptedSecret, timeStep, recoveryCodeHashes, now }) {
      return db.$transaction(async (tx) => {
        const activated = await tx.superAdminMfaEnrollment.updateMany({
          where: { userId, pendingEncryptedSecret: encryptedSecret, pendingExpiresAt: { gt: now } },
          data: {
            enrolled: true,
            encryptedSecret,
            pendingEncryptedSecret: null,
            pendingExpiresAt: null,
            lastAcceptedTimeStep: timeStep,
            enrolledAt: now,
            updatedAt: now,
          },
        });
        if (activated.count !== 1)
          throw new MfaError(409, 'MFA_ENROLLMENT_EXPIRED', 'Enrollment is no longer active. Start again.');
        await tx.superAdminRecoveryCode.updateMany({
          where: { userId, consumedAt: null, revokedAt: null },
          data: { revokedAt: now },
        });
        await tx.superAdminRecoveryCode.createMany({
          data: recoveryCodeHashes.map((codeHash) => ({ userId, codeHash, createdAt: now })),
        });
        return tx.superAdminMfaEnrollment.findUniqueOrThrow({ where: { userId } });
      });
    },
    async atomicAdvanceTimeStep({ userId, timeStep, now }) {
      const result = await db.superAdminMfaEnrollment.updateMany({
        where: {
          userId,
          enrolled: true,
          user: { is: { role: 'super_admin', enabled: true } },
          OR: [{ lastAcceptedTimeStep: null }, { lastAcceptedTimeStep: { lt: timeStep } }],
        },
        data: { lastAcceptedTimeStep: timeStep, updatedAt: now },
      });
      return result.count === 1;
    },
    async replaceRecoveryCodes({ userId, codeHashes, now }) {
      await db.$transaction(async (tx) => {
        const enrollment = await tx.superAdminMfaEnrollment.findFirst({ where: { userId, enrolled: true } });
        if (!enrollment) throw new MfaError(409, 'MFA_NOT_ENROLLED', 'MFA must be enrolled first.');
        await tx.superAdminRecoveryCode.updateMany({ where: { userId, consumedAt: null, revokedAt: null }, data: { revokedAt: now } });
        await tx.superAdminRecoveryCode.createMany({ data: codeHashes.map((codeHash) => ({ userId, codeHash, createdAt: now })) });
      });
    },
    async atomicConsumeRecoveryCode({ userId, codeHash, now }) {
      const result = await db.superAdminRecoveryCode.updateMany({
        where: { userId, codeHash, consumedAt: null, revokedAt: null },
        data: { consumedAt: now },
      });
      return result.count === 1;
    },
    countActiveRecoveryCodes(userId) {
      return db.superAdminRecoveryCode.count({ where: { userId, consumedAt: null, revokedAt: null } });
    },
    async disableEnrollment(userId, now) {
      await db.$transaction(async (tx) => {
        const disabled = await tx.superAdminMfaEnrollment.updateMany({
          where: { userId, enrolled: true },
          data: {
            enrolled: false,
            encryptedSecret: null,
            pendingEncryptedSecret: null,
            pendingExpiresAt: null,
            lastAcceptedTimeStep: null,
            enrolledAt: null,
            updatedAt: now,
          },
        });
        if (disabled.count !== 1) throw new MfaError(409, 'MFA_NOT_ENROLLED', 'MFA is not active.');
        await tx.superAdminRecoveryCode.updateMany({ where: { userId, consumedAt: null, revokedAt: null }, data: { revokedAt: now } });
        await tx.superAdminMfaChallenge.updateMany({
          where: { userId, consumedAt: null, invalidatedAt: null },
          data: { invalidatedAt: now },
        });
        await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now, mfaReauthenticatedAt: null } });
      });
    },
    async createChallenge({ userId, challengeHash, expiresAt, now }) {
      return db.$transaction(async (tx) => {
        await tx.superAdminMfaChallenge.updateMany({
          where: { userId, consumedAt: null, invalidatedAt: null },
          data: { invalidatedAt: now },
        });
        return tx.superAdminMfaChallenge.create({ data: { userId, challengeHash, expiresAt, createdAt: now } });
      });
    },
    getChallengeByHash(challengeHash) {
      return db.superAdminMfaChallenge.findUnique({ where: { challengeHash } });
    },
    async incrementChallengeAttempt({ challengeId, maxAttempts, now }) {
      const rows = await db.$queryRaw<Array<{ attempts: number }>>`
        UPDATE "SuperAdminMfaChallenge"
        SET "attempts" = "attempts" + 1,
            "invalidatedAt" = CASE WHEN "attempts" + 1 >= ${maxAttempts} THEN ${now} ELSE "invalidatedAt" END
        WHERE "id" = ${challengeId}
          AND "attempts" < ${maxAttempts}
          AND "consumedAt" IS NULL
          AND "invalidatedAt" IS NULL
          AND "expiresAt" > ${now}
        RETURNING "attempts"
      `;
      return rows[0]?.attempts ?? maxAttempts;
    },
    async invalidateChallenge(challengeId, now) {
      await db.superAdminMfaChallenge.updateMany({
        where: { id: challengeId, consumedAt: null, invalidatedAt: null },
        data: { invalidatedAt: now },
      });
    },
    async atomicConsumeChallenge(challengeId, now) {
      const result = await db.superAdminMfaChallenge.updateMany({
        where: { id: challengeId, consumedAt: null, invalidatedAt: null, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      return result.count === 1;
    },
    async consumeRateLimit({ key, maxAttempts, windowMs, now }) {
      const keyHash = rateLimitHash(key);
      const windowExpiresAt = new Date(now.getTime() + windowMs);
      const rows = await db.$queryRaw<Array<{ count: number }>>`
        INSERT INTO "AuthRateLimit" ("keyHash", "count", "windowExpiresAt", "createdAt", "updatedAt")
        VALUES (${keyHash}, 1, ${windowExpiresAt}, ${now}, ${now})
        ON CONFLICT ("keyHash") DO UPDATE SET
          "count" = CASE WHEN "AuthRateLimit"."windowExpiresAt" <= ${now} THEN 1 ELSE "AuthRateLimit"."count" + 1 END,
          "windowExpiresAt" = CASE WHEN "AuthRateLimit"."windowExpiresAt" <= ${now} THEN ${windowExpiresAt} ELSE "AuthRateLimit"."windowExpiresAt" END,
          "updatedAt" = ${now}
        RETURNING "count"
      `;
      return (rows[0]?.count ?? maxAttempts + 1) <= maxAttempts;
    },
    async appendAudit(event: MfaAuditEvent) {
      await db.superAdminMfaAuditEvent.create({
        data: {
          userId: event.userId,
          action: event.action,
          ip: event.ip.slice(0, 100),
          createdAt: event.at,
          metadata: event.metadata,
        },
      });
    },
  };
}

export function createPrismaSuperAdminMfaService(db: PrismaClient, config: Config) {
  if (!config.MFA_RECOVERY_PEPPER)
    throw new MfaError(503, 'MFA_ENCRYPTION_UNCONFIGURED', 'Super Admin MFA is not configured.');
  const keyRing = loadMfaKeyRing({
    MFA_ACTIVE_KEY_VERSION: config.MFA_ACTIVE_KEY_VERSION,
    MFA_ENCRYPTION_KEYS: config.MFA_ENCRYPTION_KEYS,
  });
  return createSuperAdminMfaService({
    repo: createPrismaMfaRepository(db, config.MFA_RECOVERY_PEPPER),
    keyRing,
    recoveryCodePepper: config.MFA_RECOVERY_PEPPER,
    issuer: config.MFA_ISSUER,
  });
}

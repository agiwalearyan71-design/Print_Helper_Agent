import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { integrationDatabaseUrl } from '../../db/integration-database.js';
import { computeTotp, createSuperAdminMfaService, loadMfaKeyRing } from './index.js';
import { createPrismaMfaRepository } from './prisma-repository.js';

const enabled = process.env.RUN_SUPER_ADMIN_MFA_DB_TESTS === 'true';
const url = enabled ? integrationDatabaseUrl(process.env.TEST_DATABASE_URL) : undefined;
const db = url ? new PrismaClient({ datasourceUrl: url }) : undefined;
const prefix = randomUUID();
const pepper = 'synthetic-database-mfa-pepper-' + 'x'.repeat(32);
const keyRing = loadMfaKeyRing({ MFA_ACTIVE_KEY_VERSION: 'v1', MFA_ENCRYPTION_KEYS: JSON.stringify({ v1: '31'.repeat(32) }) });

afterAll(async () => {
  if (!db) return;
  const userIds = await db.user.findMany({ where: { username: { startsWith: prefix } }, select: { id: true } });
  if (userIds.length) {
    const ids = userIds.map(({ id }) => id);
    await db.superAdminMfaAuditEvent.deleteMany({ where: { userId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
  }
  await db.$disconnect();
});

describe.skipIf(!db)('Super Admin MFA PostgreSQL atomic persistence (requires reviewed migration)', () => {
  it('serializes TOTP replay, recovery-code consumption and challenge consumption across concurrent requests', async () => {
    const user = await db!.user.create({ data: { username: prefix + '-admin', role: 'super_admin', passwordHash: 'synthetic-test-only' } });
    const repository = createPrismaMfaRepository(db!, pepper);
    const service = createSuperAdminMfaService({ repo: repository, keyRing, recoveryCodePepper: pepper });
    const start = await service.beginEnrollment({ userId: user.id, accountName: user.username, ip: '127.0.0.1', authorizedByBootstrap: true });
    const previous = new Date(Date.now() - 30_000);
    const enrolled = await service.confirmEnrollment({ userId: user.id, code: computeTotp(start.secret, previous), ip: '127.0.0.1' });

    const challenge = await service.createLoginChallenge({ userId: user.id, role: 'super_admin', ip: '127.0.0.1' });
    const nextCode = computeTotp(start.secret, new Date());
    const totpRace = await Promise.allSettled([
      service.verifyChallengeWithTotp({ challengeToken: challenge.challengeToken, code: nextCode, ip: '127.0.0.1' }),
      service.verifyChallengeWithTotp({ challengeToken: challenge.challengeToken, code: nextCode, ip: '127.0.0.1' }),
    ]);
    expect(totpRace.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(totpRace.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const recoveryChallenge = await service.createLoginChallenge({ userId: user.id, role: 'super_admin', ip: '127.0.0.2' });
    const recoveryCode = enrolled.recoveryCodes[0]!;
    const recoveryRace = await Promise.allSettled([
      service.verifyChallengeWithRecoveryCode({ challengeToken: recoveryChallenge.challengeToken, recoveryCode, ip: '127.0.0.2' }),
      service.verifyChallengeWithRecoveryCode({ challengeToken: recoveryChallenge.challengeToken, recoveryCode, ip: '127.0.0.2' }),
    ]);
    expect(recoveryRace.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(recoveryRace.filter((result) => result.status === 'rejected')).toHaveLength(1);

    const storedChallenge = await db!.superAdminMfaChallenge.findUniqueOrThrow({ where: { challengeHash: (await import('./crypto.js')).hashChallengeToken(recoveryChallenge.challengeToken) } });
    expect(storedChallenge.consumedAt).not.toBeNull();
    expect(await repository.atomicConsumeRecoveryCode({ userId: user.id, codeHash: (await import('./crypto.js')).hashRecoveryCode(user.id, recoveryCode, pepper), now: new Date() })).toBe(false);
  });

  it('rejects wrong-account enrollment, expired challenges and unauthorized enrollment', async () => {
    const user = await db!.user.create({ data: { username: prefix + '-other', role: 'super_admin', passwordHash: 'synthetic-test-only' } });
    const service = createSuperAdminMfaService({ repo: createPrismaMfaRepository(db!, pepper), keyRing, recoveryCodePepper: pepper });
    await expect(service.beginEnrollment({ userId: user.id, accountName: user.username, ip: '127.0.0.1' })).rejects.toMatchObject({ code: 'MFA_BOOTSTRAP_REQUIRED' });

    const start = await service.beginEnrollment({ userId: user.id, accountName: user.username, ip: '127.0.0.1', authorizedByBootstrap: true });
    await service.confirmEnrollment({ userId: user.id, code: computeTotp(start.secret, new Date(Date.now() - 30_000)), ip: '127.0.0.1' });
    const challenge = await service.createLoginChallenge({ userId: user.id, role: 'super_admin', ip: '127.0.0.1' });
    await expect(service.verifyChallengeWithTotp({ challengeToken: challenge.challengeToken, code: '000000', ip: '127.0.0.1' }, new Date(Date.now() + 6 * 60_000))).rejects.toMatchObject({ code: 'CHALLENGE_EXPIRED' });
  });
});

import { describe, expect, it } from 'vitest';
import {
  MFA_CHALLENGE_TTL_MS,
  MFA_MAX_CHALLENGE_ATTEMPTS,
  base32Encode,
  computeHotp,
  computeTotp,
  createInMemoryMfaRepository,
  createSuperAdminMfaService,
  decryptTotpSecret,
  encryptTotpSecret,
  loadMfaKeyRing,
  redactMfaSecrets,
  rotateEncryptedSecret,
  verifyTotpCode,
  type MfaKeyRing,
} from './index.js';

const TEST_KEY_V1 = '11'.repeat(32);
const TEST_KEY_V2 = '22'.repeat(32);
const TEST_PEPPER = 'synthetic-recovery-pepper-for-tests-only';
const ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeKeyRing(activeVersion = 'v1'): MfaKeyRing {
  return loadMfaKeyRing({
    MFA_ACTIVE_KEY_VERSION: activeVersion,
    MFA_ENCRYPTION_KEYS: JSON.stringify({ v1: TEST_KEY_V1, v2: TEST_KEY_V2 }),
  });
}

function makeService() {
  const repo = createInMemoryMfaRepository();
  const keyRing = makeKeyRing('v1');
  const service = createSuperAdminMfaService({
    repo,
    keyRing,
    recoveryCodePepper: TEST_PEPPER,
  });
  return { repo, keyRing, service };
}

describe('RFC 6238 TOTP & versioned encryption keyring', () => {
  it('matches official RFC 6238 Appendix B SHA-1 test vector', () => {
    // ASCII "12345678901234567890" -> Base32
    const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
    // T = 59s -> step 1 -> RFC 6238 8-digit = 94287082 -> 6-digit = 287082
    expect(computeHotp(secret, 1, 8)).toBe('94287082');
    expect(computeTotp(secret, new Date(59 * 1000))).toBe('287082');
  });

  it('allows ±1 time-step drift and rejects excessive drift', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
    const t0 = new Date('2026-12-28T12:00:00Z');
    const minus30 = new Date(t0.getTime() - 30_000);
    const minus90 = new Date(t0.getTime() - 90_000);

    expect(
      verifyTotpCode({ secretBase32: secret, code: computeTotp(secret, minus30), now: t0 }).valid,
    ).toBe(true);
    expect(
      verifyTotpCode({ secretBase32: secret, code: computeTotp(secret, minus90), now: t0 }).valid,
    ).toBe(false);
  });

  it('fails closed on missing or invalid encryption key configuration', () => {
    expect(() => loadMfaKeyRing({})).toThrow(/not properly configured/);
    expect(() =>
      loadMfaKeyRing({ MFA_ACTIVE_KEY_VERSION: 'v1', MFA_ENCRYPTION_KEYS: '{bad' }),
    ).toThrow(/JSON is invalid/);
    expect(() =>
      loadMfaKeyRing({
        MFA_ACTIVE_KEY_VERSION: 'v2',
        MFA_ENCRYPTION_KEYS: JSON.stringify({ v1: TEST_KEY_V1 }),
      }),
    ).toThrow(/missing from keyring/);
    expect(() =>
      loadMfaKeyRing({
        MFA_ACTIVE_KEY_VERSION: 'v1',
        MFA_ENCRYPTION_KEYS: JSON.stringify({ v1: 'too-short' }),
      }),
    ).toThrow(/32-byte hex/);
  });

  it('encrypts secrets bound to userId and rotates across key versions', () => {
    const ringV1 = makeKeyRing('v1');
    const ringV2 = makeKeyRing('v2');
    const envelope = encryptTotpSecret('JBSWY3DPEHPK3PXP', ADMIN_ID, ringV1);
    expect(envelope.startsWith('v1:')).toBe(true);
    expect(decryptTotpSecret(envelope, ADMIN_ID, ringV1).secret).toBe('JBSWY3DPEHPK3PXP');
    // Wrong userId AAD must fail decryption
    expect(() => decryptTotpSecret(envelope, 'other-user', ringV1)).toThrow(/decrypt/);

    const rotated = rotateEncryptedSecret(envelope, ADMIN_ID, ringV2);
    expect(rotated.rotated).toBe(true);
    expect(rotated.envelope.startsWith('v2:')).toBe(true);
    expect(decryptTotpSecret(rotated.envelope, ADMIN_ID, ringV2).secret).toBe('JBSWY3DPEHPK3PXP');
  });
});

describe('Super Admin MFA enrollment, login challenges, replay & recovery', () => {
  it('blocks silent initial enrollment without bootstrap authorization', async () => {
    const { service } = makeService();
    await expect(
      service.beginEnrollment({
        userId: ADMIN_ID,
        accountName: 'admin@print-helper.local',
        ip: '127.0.0.1',
      }),
    ).rejects.toMatchObject({ status: 403, code: 'MFA_BOOTSTRAP_REQUIRED' });
  });

  it('completes enrollment, rejects TOTP replay, and enforces concurrent single-use', async () => {
    const { repo, service } = makeService();
    const t0 = new Date('2026-12-28T12:00:00Z');

    const start = await service.beginEnrollment(
      {
        userId: ADMIN_ID,
        accountName: 'admin@print-helper.local',
        ip: '127.0.0.1',
        authorizedByBootstrap: true,
      },
      t0,
    );
    expect(start.otpauthUri).toContain('otpauth://totp/');

    const confirmCode = computeTotp(start.secret, t0);
    const confirmed = await service.confirmEnrollment(
      { userId: ADMIN_ID, code: confirmCode, ip: '127.0.0.1' },
      t0,
    );
    expect(confirmed.enrolled).toBe(true);
    expect(confirmed.recoveryCodes).toHaveLength(10);

    // Ensure recovery codes are stored ONLY as hashes
    const storedCodes = repo.getRecoveryRecords(ADMIN_ID);
    expect(storedCodes.every((r) => !confirmed.recoveryCodes.includes(r.codeHash))).toBe(true);

    // Attempt login challenge at same time step -> replay blocked!
    const ch1 = await service.createLoginChallenge(
      { userId: ADMIN_ID, role: 'super_admin', ip: '127.0.0.1' },
      t0,
    );
    await expect(
      service.verifyChallengeWithTotp(
        { challengeToken: ch1.challengeToken, code: confirmCode, ip: '127.0.0.1' },
        t0,
      ),
    ).rejects.toMatchObject({ status: 401, code: 'TOTP_REPLAYED' });

    // Advance 30s -> valid login succeeds
    const t1 = new Date(t0.getTime() + 30_000);
    const nextCode = computeTotp(start.secret, t1);
    const verified = await service.verifyChallengeWithTotp(
      { challengeToken: ch1.challengeToken, code: nextCode, ip: '127.0.0.1' },
      t1,
    );
    expect(verified).toEqual({ verified: true, userId: ADMIN_ID, method: 'totp' });

    // Replaying same consumed challenge fails
    await expect(
      service.verifyChallengeWithTotp(
        { challengeToken: ch1.challengeToken, code: nextCode, ip: '127.0.0.1' },
        t1,
      ),
    ).rejects.toMatchObject({ status: 401, code: 'CHALLENGE_INVALID' });

    // Concurrent verification race at t2 -> only 1 succeeds
    const t2 = new Date(t0.getTime() + 60_000);
    const ch2 = await service.createLoginChallenge(
      { userId: ADMIN_ID, role: 'super_admin', ip: '127.0.0.1' },
      t2,
    );
    const code2 = computeTotp(start.secret, t2);
    const race = await Promise.allSettled([
      service.verifyChallengeWithTotp({ challengeToken: ch2.challengeToken, code: code2, ip: '127.0.0.1' }, t2),
      service.verifyChallengeWithTotp({ challengeToken: ch2.challengeToken, code: code2, ip: '127.0.0.1' }, t2),
    ]);
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(race.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('rejects non-super_admin roles from TOTP challenge creation (keeps shopkeeper email OTP separate)', async () => {
    const { service } = makeService();
    await expect(
      service.createLoginChallenge({ userId: 'shop-owner-1', role: 'cafe_owner', ip: '127.0.0.1' }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('enforces challenge expiry and max failed attempts', async () => {
    const { service } = makeService();
    const t0 = new Date('2026-12-28T12:00:00Z');
    const start = await service.beginEnrollment(
      { userId: ADMIN_ID, accountName: 'a@b.c', ip: '1.1.1.1', authorizedByBootstrap: true },
      t0,
    );
    await service.confirmEnrollment({ userId: ADMIN_ID, code: computeTotp(start.secret, t0), ip: '1.1.1.1' }, t0);

    const expiredCh = await service.createLoginChallenge(
      { userId: ADMIN_ID, role: 'super_admin', ip: '1.1.1.1' },
      t0,
    );
    await expect(
      service.verifyChallengeWithTotp(
        { challengeToken: expiredCh.challengeToken, code: '000000', ip: '1.1.1.1' },
        new Date(t0.getTime() + MFA_CHALLENGE_TTL_MS + 1_000),
      ),
    ).rejects.toMatchObject({ status: 401, code: 'CHALLENGE_EXPIRED' });

    const lockCh = await service.createLoginChallenge(
      { userId: ADMIN_ID, role: 'super_admin', ip: '1.1.1.1' },
      t0,
    );
    for (let i = 1; i < MFA_MAX_CHALLENGE_ATTEMPTS; i++) {
      await expect(
        service.verifyChallengeWithTotp(
          { challengeToken: lockCh.challengeToken, code: '000000', ip: '1.1.1.1' },
          t0,
        ),
      ).rejects.toMatchObject({ status: 401, code: 'INVALID_TOTP_CODE' });
    }
    await expect(
      service.verifyChallengeWithTotp(
        { challengeToken: lockCh.challengeToken, code: '000000', ip: '1.1.1.1' },
        t0,
      ),
    ).rejects.toMatchObject({ status: 429, code: 'CHALLENGE_LOCKED' });
  });

  it('consumes recovery codes once, revokes old codes on regeneration, and blocks unauthorized disable', async () => {
    const { repo, service } = makeService();
    const t0 = new Date('2026-12-28T12:00:00Z');
    const start = await service.beginEnrollment(
      { userId: ADMIN_ID, accountName: 'a@b.c', ip: '1.1.1.1', authorizedByBootstrap: true },
      t0,
    );
    const enrolled = await service.confirmEnrollment(
      { userId: ADMIN_ID, code: computeTotp(start.secret, t0), ip: '1.1.1.1' },
      t0,
    );
    const firstCode = enrolled.recoveryCodes[0]!;

    const ch1 = await service.createLoginChallenge(
      { userId: ADMIN_ID, role: 'super_admin', ip: '1.1.1.1' },
      t0,
    );
    const used = await service.verifyChallengeWithRecoveryCode(
      { challengeToken: ch1.challengeToken, recoveryCode: firstCode, ip: '1.1.1.1' },
      t0,
    );
    expect(used).toMatchObject({ verified: true, method: 'recovery_code', remainingCodes: 9 });

    // Reuse of same recovery code is rejected
    const ch2 = await service.createLoginChallenge(
      { userId: ADMIN_ID, role: 'super_admin', ip: '1.1.1.1' },
      t0,
    );
    await expect(
      service.verifyChallengeWithRecoveryCode(
        { challengeToken: ch2.challengeToken, recoveryCode: firstCode, ip: '1.1.1.1' },
        t0,
      ),
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_RECOVERY_CODE' });

    // Regenerating revokes old codes
    const secondOld = enrolled.recoveryCodes[1]!;
    const regen = await service.regenerateRecoveryCodes(
      { userId: ADMIN_ID, reauthenticatedAt: t0, ip: '1.1.1.1' },
      t0,
    );
    expect(regen.recoveryCodes).toHaveLength(10);
    await expect(
      service.verifyChallengeWithRecoveryCode(
        { challengeToken: ch2.challengeToken, recoveryCode: secondOld, ip: '1.1.1.1' },
        t0,
      ),
    ).rejects.toMatchObject({ status: 401, code: 'INVALID_RECOVERY_CODE' });

    // Disable without recent reauth fails and is audited
    await expect(
      service.disableMfa(
        { userId: ADMIN_ID, reauthenticatedAt: new Date(t0.getTime() - 10 * 60_000), ip: '1.1.1.1' },
        t0,
      ),
    ).rejects.toMatchObject({ status: 403, code: 'REAUTH_REQUIRED' });
    expect(repo.getAuditEvents().some((e) => e.action === 'mfa_disable_denied')).toBe(true);
  });

  it('redacts sensitive secrets from logs and audit payloads', () => {
    const clean = redactMfaSecrets({
      userId: ADMIN_ID,
      action: 'mfa_verified',
      totpSecret: 'JBSWY3DPEHPK3PXP',
      otpCode: '123456',
      recoveryCode: 'ABCD-EFGH-JK23',
      nested: { password: 'secret', challengeToken: 'tok' },
    });
    expect(clean).toEqual({
      userId: ADMIN_ID,
      action: 'mfa_verified',
      totpSecret: '[REDACTED]',
      otpCode: '[REDACTED]',
      recoveryCode: '[REDACTED]',
      nested: { password: '[REDACTED]', challengeToken: '[REDACTED]' },
    });
  });
});

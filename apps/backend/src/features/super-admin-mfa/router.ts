import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import { HttpError } from '../../middleware/errors.js';
import { requireAdmin, revokeSession } from '../auth/session.js';
import { passwordSchema, verifyPasswordAndUpgrade } from '../auth/password.js';
import type { SuperAdminMfaService } from './service.js';
import { MFA_REAUTH_WINDOW_MS } from './types.js';
import { loginRateLimits, loginUserRateLimit } from '../auth/email-otp.js';

const passwordBody = z.object({ password: passwordSchema }).strict();
const codeBody = z.object({ code: z.string().length(6) }).strict();

async function currentAdminSession(db: PrismaClient, user: { id: string; sessionId: string }) {
  const now = new Date();
  const session = await db.session.findFirst({
    where: { id: user.sessionId, userId: user.id, revokedAt: null, expiresAt: { gt: now } },
    select: { mfaReauthenticatedAt: true },
  });
  if (!session) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in again.');
  return session;
}

export function superAdminMfaRouter(db: PrismaClient | undefined, config: Config, mfa: SuperAdminMfaService | undefined) {
  const router = Router();

  router.get('/status', async (req, res) => {
    if (!db || !mfa) throw new HttpError(503, 'MFA_UNAVAILABLE', 'Super Admin verification is unavailable.');
    const admin = await requireAdmin(db, req);
    const enrollment = await db.superAdminMfaEnrollment.findUnique({ where: { userId: admin.id } });
    const remainingRecoveryCodes = enrollment?.enrolled
      ? await db.superAdminRecoveryCode.count({ where: { userId: admin.id, consumedAt: null, revokedAt: null } })
      : 0;
    res.json({ enrolled: Boolean(enrollment?.enrolled), enrolledAt: enrollment?.enrolledAt?.toISOString() ?? null, remainingRecoveryCodes });
  });

  router.post('/reauthenticate', async (req, res) => {
    if (!db || !mfa) throw new HttpError(503, 'MFA_UNAVAILABLE', 'Super Admin verification is unavailable.');
    const admin = await requireAdmin(db, req);
    const parsed = passwordBody.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'A valid password is required.');
    await loginRateLimits(db, config, `mfa-reauth:${admin.username}`, req.ip ?? 'unknown');
    await loginUserRateLimit(db, config, admin.id);
    const user = await db.user.findFirst({ where: { id: admin.id, role: 'super_admin', enabled: true }, select: { passwordHash: true } });
    const result = await verifyPasswordAndUpgrade(parsed.data.password, user?.passwordHash);
    if (!result.valid || !user) {
      await db.superAdminMfaAuditEvent.create({ data: { userId: admin.id, action: 'mfa_failed', ip: (req.ip ?? '').slice(0, 100), metadata: { stage: 'reauthentication' } } });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Password verification failed.');
    }
    if (result.upgradedHash) {
      const upgraded = await db.user.updateMany({ where: { id: admin.id, passwordHash: user.passwordHash }, data: { passwordHash: result.upgradedHash } });
      if (upgraded.count !== 1) throw new HttpError(401, 'INVALID_CREDENTIALS', 'Password verification failed.');
    }
    const now = new Date();
    const updated = await db.session.updateMany({
      where: { id: admin.sessionId, userId: admin.id, revokedAt: null, expiresAt: { gt: now } },
      data: { mfaReauthenticatedAt: now },
    });
    if (updated.count !== 1) throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in again.');
    await db.superAdminMfaAuditEvent.create({ data: { userId: admin.id, action: 'mfa_reauthenticated', ip: (req.ip ?? '').slice(0, 100) } });
    res.json({ expiresInSeconds: Math.floor(MFA_REAUTH_WINDOW_MS / 1000) });
  });

  router.post('/enrollment', async (req, res) => {
    if (!db || !mfa) throw new HttpError(503, 'MFA_UNAVAILABLE', 'Super Admin verification is unavailable.');
    const admin = await requireAdmin(db, req);
    const session = await currentAdminSession(db, admin);
    const enrollment = await mfa.beginEnrollment({
      userId: admin.id,
      accountName: admin.username,
      ip: req.ip ?? '',
      reauthenticatedAt: session.mfaReauthenticatedAt,
    });
    const qrDataUrl = await QRCode.toDataURL(enrollment.otpauthUri, { errorCorrectionLevel: 'M', margin: 2, width: 240 });
    res.status(201).json({ qrDataUrl, manualKey: enrollment.secret, expiresAt: enrollment.expiresAt.toISOString() });
  });

  router.post('/enrollment/confirm', async (req, res) => {
    if (!db || !mfa) throw new HttpError(503, 'MFA_UNAVAILABLE', 'Super Admin verification is unavailable.');
    const admin = await requireAdmin(db, req);
    const parsed = codeBody.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Enter a valid six-digit code.');
    const confirmed = await mfa.confirmEnrollment({ userId: admin.id, code: parsed.data.code, ip: req.ip ?? '' });
    res.json({ enrolled: confirmed.enrolled, recoveryCodes: confirmed.recoveryCodes });
  });

  router.post('/recovery-codes', async (req, res) => {
    if (!db || !mfa) throw new HttpError(503, 'MFA_UNAVAILABLE', 'Super Admin verification is unavailable.');
    const admin = await requireAdmin(db, req);
    const session = await currentAdminSession(db, admin);
    const regenerated = await mfa.regenerateRecoveryCodes({ userId: admin.id, reauthenticatedAt: session.mfaReauthenticatedAt, ip: req.ip ?? '' });
    res.json(regenerated);
  });

  router.post('/disable', async (req, res) => {
    if (!db || !mfa) throw new HttpError(503, 'MFA_UNAVAILABLE', 'Super Admin verification is unavailable.');
    const admin = await requireAdmin(db, req);
    const session = await currentAdminSession(db, admin);
    await mfa.disableMfa({ userId: admin.id, reauthenticatedAt: session.mfaReauthenticatedAt, ip: req.ip ?? '' });
    await revokeSession(db, req, res, config);
    res.sendStatus(204);
  });

  return router;
}

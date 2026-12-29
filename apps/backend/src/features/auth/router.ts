import { Router } from 'express';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import { HttpError } from '../../middleware/errors.js';
import { verifyPasswordAndUpgrade } from './password.js';
import { newSession, requireSession, revokeSession } from './session.js';
import { challengeStatus, createLoginChallenge, loginRateLimits, loginUserRateLimit, otpIpRateLimit, resendLoginCode, verifyLoginCode } from './email-otp.js';
import { registrationRouter } from './registration.js';
import { effectiveStatus } from '../admin/dashboard.js';
import type { SuperAdminMfaService } from '../super-admin-mfa/service.js';
const loginSchema = z
  .object({ username: z.string().trim().min(3).max(254), password: z.string().min(1).max(128) })
  .strict();
export function enforceSuperAdminMfaBoundary(config: Config, role: string) {
  if (role === 'super_admin' && !config.SUPER_ADMIN_MFA_ENABLED)
    throw new HttpError(503, 'SUPER_ADMIN_MFA_REQUIRED', 'Super Admin sign-in is disabled until multi-factor authentication is configured.');
}

const challengeSchema = z.object({ challengeId: z.string().min(32).max(100) }).strict();
const verifySchema = challengeSchema.extend({ code: z.string().length(6) }).strict();
export function authRouter(config: Config, db?: PrismaClient, mfa?: SuperAdminMfaService) {
  const router = Router();
  router.use(registrationRouter(config, db));
  router.post('/login', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid username or password');
    const { username, password } = parsed.data;
    const identifier = username.toLowerCase();
    await loginRateLimits(db, config, identifier, req.ip ?? 'unknown');
    const user = await db.user.findFirst({ where: { OR: [{ username: identifier }, { email: identifier }] }, include: { shop: true } });
    if (user) await loginUserRateLimit(db, config, user.id);
    const { valid, upgradedHash } = await verifyPasswordAndUpgrade(password, user?.passwordHash);
    if (!valid || !user?.enabled) {
      await db.authAuditEvent.create({ data: { userId: user?.id ?? null, action: 'login_password_failed', ip: (req.ip ?? 'unknown').slice(0, 100) } });
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    }
    if (upgradedHash) {
      const upgraded = await db.user.updateMany({
        where: { id: user.id, passwordHash: user.passwordHash },
        data: { passwordHash: upgradedHash },
      });
      if (upgraded.count !== 1)
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    }
    enforceSuperAdminMfaBoundary(config, user.role);
    if (user.role === 'super_admin') {
      if (!mfa) throw new HttpError(503, 'MFA_UNAVAILABLE', 'Super Admin verification is unavailable.');
      const challenge = await mfa.createLoginChallenge({ userId: user.id, role: user.role, ip: req.ip ?? '' });
      res.status(202).json({ challengeToken: challenge.challengeToken, expiresInSeconds: challenge.expiresInSeconds });
      return;
    }
    const challenge = await createLoginChallenge(db, config, user, req.ip ?? 'unknown');
    res.status(202).json(challenge);
  });
  router.post('/login/verify', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = verifySchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid challenge or code');
    await otpIpRateLimit(db, config, 'verify', req.ip ?? 'unknown');
    const userId = await verifyLoginCode(db, config, parsed.data.challengeId, parsed.data.code, req.ip ?? 'unknown');
    const user = await db.user.findUnique({ where: { id: userId }, include: { shop: true } });
    if (!user?.enabled || user.role !== 'cafe_owner' || !user.shop || !['active', 'trial'].includes(effectiveStatus(user.shop, new Date())))
      throw new HttpError(403, 'SHOP_INACTIVE', 'Shop access unavailable.');
    await newSession(db, user.id, req, res, config);
    res.json({ username: user.username, role: user.role });
  });
  const mfaVerifySchema = z.object({ challengeToken: z.string().min(32).max(128), code: z.string().length(6) }).strict();
  router.post('/login/mfa/totp', async (req, res) => {
    if (!db || !mfa) throw new HttpError(503, 'MFA_UNAVAILABLE', 'Super Admin verification is unavailable.');
    const parsed = mfaVerifySchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid MFA challenge or code.');
    const result = await mfa.verifyChallengeWithTotp({ ...parsed.data, ip: req.ip ?? '' });
    const user = await db.user.findFirst({ where: { id: result.userId, role: 'super_admin', enabled: true }, select: { id: true, username: true } });
    if (!user) throw new HttpError(401, 'CHALLENGE_INVALID', 'MFA challenge is invalid or expired.');
    await newSession(db, user.id, req, res, config);
    res.json({ username: user.username, role: 'super_admin' });
  });
  const mfaRecoverySchema = z.object({ challengeToken: z.string().min(32).max(128), recoveryCode: z.string().min(8).max(32) }).strict();
  router.post('/login/mfa/recovery', async (req, res) => {
    if (!db || !mfa) throw new HttpError(503, 'MFA_UNAVAILABLE', 'Super Admin verification is unavailable.');
    const parsed = mfaRecoverySchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid MFA challenge or recovery code.');
    const result = await mfa.verifyChallengeWithRecoveryCode({ ...parsed.data, ip: req.ip ?? '' });
    const user = await db.user.findFirst({ where: { id: result.userId, role: 'super_admin', enabled: true }, select: { id: true, username: true } });
    if (!user) throw new HttpError(401, 'CHALLENGE_INVALID', 'MFA challenge is invalid or expired.');
    await newSession(db, user.id, req, res, config);
    res.json({ username: user.username, role: 'super_admin', remainingRecoveryCodes: result.remainingCodes });
  });
  router.post('/login/resend', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = challengeSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'INVALID_INPUT', 'Invalid login challenge');
    await otpIpRateLimit(db, config, 'resend', req.ip ?? 'unknown');
    res.json(await resendLoginCode(db, config, parsed.data.challengeId, req.ip ?? 'unknown'));
  });
  router.get('/login/challenge/:challengeId', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    const parsed = challengeSchema.safeParse(req.params);
    if (!parsed.success) throw new HttpError(404, 'CHALLENGE_NOT_FOUND', 'Login challenge not found.');
    await otpIpRateLimit(db, config, 'verify', req.ip ?? 'unknown');
    res.json(await challengeStatus(db, config, parsed.data.challengeId));
  });
  router.get('/session', async (req, res) => {
    const user = await requireSession(db, req);
    res.json({ username: user.username, role: user.role });
  });
  router.post('/logout', async (req, res) => {
    if (!db) throw new HttpError(503, 'DATABASE_UNAVAILABLE', 'Database unavailable');
    await revokeSession(db, req, res, config);
    res.sendStatus(204);
  });
  return router;
}
